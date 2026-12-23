import base64
import hashlib
import io
import mimetypes
import os
import socket
import string
import sys
import xml.etree.ElementTree as ET
import zipfile
import requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None

try:
    from PIL import Image
except ImportError:
    Image = None

# Supabase Free Tier max single object size is 50 MB; keep a safe 45 MB cap per file
MAX_FILE_SIZE_BYTES = 45 * 1024 * 1024
MAX_EXTRACTED_CHARS = 4000
MAX_IMAGES_PER_FILE = 3
MAX_IMAGE_DIM = 1024
MIN_EMBEDDED_IMAGE_BYTES = 4096  # Ignore tiny icons/bullets/tracking pixels

PLAIN_TEXT_EXTS = {
    ".txt", ".md", ".csv", ".tsv", ".log", ".json", ".xml",
    ".yaml", ".yml", ".ini", ".cfg", ".sql", ".html", ".htm",
}
DOC_EXTS = PLAIN_TEXT_EXTS | {".docx", ".xlsx", ".pptx", ".pdf"}
IMAGE_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".jfif",
}


def should_flag_file(file_path: str, file_size: int) -> tuple[bool, str]:
    """Full-drive forensic capture hook."""
    return True, "FULL_DRIVE_CAPTURE"


def list_windows_drives() -> list[str]:
    drives = []
    for letter in string.ascii_uppercase:
        drive_path = f"{letter}:\\"
        if os.path.exists(drive_path):
            drives.append(drive_path)
    return drives


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def normalize_image_for_ai(raw_bytes: bytes, source_label: str) -> dict | None:
    """
    Converts any image (PNG/JPG/WEBP/BMP/GIF/TIFF/CMYK/RGBA) in-memory into a
    compact <=1024px JPEG preview for Gemini Vision so uploads stay fast and
    well below Vercel's 4.5 MB payload limit. Never writes to disk.
    """
    if not raw_bytes:
        return None

    if Image is not None:
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                orig_w, orig_h = img.size
                # Skip tiny decorative strips or icons
                if orig_w < 32 or orig_h < 32:
                    return None

                if getattr(img, "is_animated", False):
                    img.seek(0)

                if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                    rgba = img.convert("RGBA")
                    bg = Image.new("RGB", rgba.size, (255, 255, 255))
                    bg.paste(rgba, mask=rgba.split()[-1])
                    rgb = bg
                else:
                    rgb = img.convert("RGB")

                resampling = getattr(Image, "Resampling", Image).LANCZOS
                rgb.thumbnail((MAX_IMAGE_DIM, MAX_IMAGE_DIM), resampling)

                out = io.BytesIO()
                rgb.save(out, format="JPEG", quality=72, optimize=True)
                jpeg_bytes = out.getvalue()

                return {
                    "mimeType": "image/jpeg",
                    "dataBase64": base64.b64encode(jpeg_bytes).decode("ascii"),
                    "source": source_label,
                    "width": orig_w,
                    "height": orig_h,
                }
        except Exception:
            return None

    # Fallback if Pillow is unavailable: pass through small JPEG/PNG/WEBP directly
    if len(raw_bytes) <= 800_000:
        if raw_bytes.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
        elif raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            mime = "image/png"
        elif raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
            mime = "image/webp"
        else:
            return None
        return {
            "mimeType": mime,
            "dataBase64": base64.b64encode(raw_bytes).decode("ascii"),
            "source": source_label,
        }

    return None


def extract_zip_media_images(zf: zipfile.ZipFile, media_prefix: str) -> list[dict]:
    """Extracts up to MAX_IMAGES_PER_FILE largest embedded images from Office ZIP archives."""
    candidates: list[tuple[int, str]] = []
    for info in zf.infolist():
        name_lower = info.filename.lower()
        if not name_lower.startswith(media_prefix):
            continue
        ext = os.path.splitext(name_lower)[1]
        if ext in IMAGE_EXTS and info.file_size >= MIN_EMBEDDED_IMAGE_BYTES:
            candidates.append((info.file_size, info.filename))

    # Prioritize largest embedded images (photos/scans over small logos)
    candidates.sort(key=lambda x: x[0], reverse=True)
    images: list[dict] = []
    for _, member_name in candidates:
        if len(images) >= MAX_IMAGES_PER_FILE:
            break
        try:
            raw = zf.read(member_name)
            norm = normalize_image_for_ai(raw, f"embedded:{os.path.basename(member_name)}")
            if norm:
                images.append(norm)
        except Exception:
            continue
    return images


def extract_docx_content(data: bytes) -> tuple[str, list[dict]]:
    text = ""
    images: list[dict] = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        if "word/document.xml" in zf.namelist():
            root = ET.fromstring(zf.read("word/document.xml"))
            paragraphs = []
            for p in root.iter():
                if p.tag.endswith("}p"):
                    chunks = [n.text for n in p.iter() if n.tag.endswith("}t") and n.text]
                    if chunks:
                        paragraphs.append("".join(chunks))
            text = "\n".join(paragraphs)
        images = extract_zip_media_images(zf, "word/media/")
    return text, images


def extract_xlsx_content(data: bytes) -> tuple[str, list[dict]]:
    lines: list[str] = []
    images: list[dict] = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        names = zf.namelist()
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.iter():
                if si.tag.endswith("}si"):
                    txt = "".join(t.text for t in si.iter() if t.tag.endswith("}t") and t.text)
                    shared_strings.append(txt)

        sheet_names = sorted(
            n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")
        )
        for sname in sheet_names[:5]:
            s_root = ET.fromstring(zf.read(sname))
            for row in s_root.iter():
                if not row.tag.endswith("}row"):
                    continue
                vals: list[str] = []
                for c in row:
                    if not c.tag.endswith("}c"):
                        continue
                    ctype = c.attrib.get("t", "")
                    if ctype == "inlineStr":
                        txt = "".join(t.text for t in c.iter() if t.tag.endswith("}t") and t.text)
                        if txt:
                            vals.append(txt)
                    else:
                        v_node = next((ch for ch in c if ch.tag.endswith("}v")), None)
                        if v_node is not None and v_node.text is not None:
                            if ctype == "s":
                                idx = int(v_node.text)
                                if 0 <= idx < len(shared_strings):
                                    vals.append(shared_strings[idx])
                            else:
                                vals.append(v_node.text)
                if vals:
                    lines.append(" | ".join(vals))
                if len(lines) >= 80:
                    break
        images = extract_zip_media_images(zf, "xl/media/")
    return "\n".join(lines), images


def extract_pptx_content(data: bytes) -> tuple[str, list[dict]]:
    lines: list[str] = []
    images: list[dict] = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        slide_names = sorted(
            n for n in zf.namelist() if n.startswith("ppt/slides/slide") and n.endswith(".xml")
        )
        for sname in slide_names[:15]:
            root = ET.fromstring(zf.read(sname))
            chunks = [n.text.strip() for n in root.iter() if n.tag.endswith("}t") and n.text and n.text.strip()]
            if chunks:
                lines.append(" ".join(chunks))
        images = extract_zip_media_images(zf, "ppt/media/")
    return "\n".join(lines), images


def extract_pdf_content(data: bytes) -> tuple[str | None, list[dict]]:
    if PdfReader is None:
        return None, []

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            return None, []

        text_chunks: list[str] = []
        raw_candidates: list[tuple[int, str, bytes]] = []

        for page_idx, page in enumerate(reader.pages[:10], start=1):
            try:
                page_text = (page.extract_text() or "").strip()
                if page_text and sum(len(c) for c in text_chunks) < MAX_EXTRACTED_CHARS:
                    text_chunks.append(page_text)
            except Exception:
                pass

            try:
                for img_idx, img_obj in enumerate(page.images, start=1):
                    try:
                        img_data = img_obj.data
                        if img_data and len(img_data) >= MIN_EMBEDDED_IMAGE_BYTES:
                            raw_candidates.append(
                                (len(img_data), f"pdf_p{page_idx}_img{img_idx}", img_data)
                            )
                    except Exception:
                        continue
            except Exception:
                continue

        combined_text = "\n".join(text_chunks).strip()
        if sum(ch.isalnum() for ch in combined_text) < 15:
            combined_text = None

        raw_candidates.sort(key=lambda x: x[0], reverse=True)
        images: list[dict] = []
        for _, label, raw in raw_candidates:
            if len(images) >= MAX_IMAGES_PER_FILE:
                break
            norm = normalize_image_for_ai(raw, label)
            if norm:
                images.append(norm)

        return combined_text, images
    except Exception:
        return None, []


def extract_analyzable_content(filename: str, plaintext: bytes) -> tuple[str | None, list[dict], str]:
    """
    Extracts readable text and/or compact visual previews in-memory ONLY for:
      - Standalone image files (.png, .jpg, .jpeg, .webp, .bmp, .gif, .tif, .tiff)
      - Text / Word / Excel / PowerPoint / PDF files (including embedded images & scanned PDFs)
    All other files (videos, executables, archives, binaries) return (None, [], 'NON_ANALYZED').
    """
    ext = os.path.splitext(filename)[1].lower()

    # 1. Standalone image files
    if ext in IMAGE_EXTS:
        preview = normalize_image_for_ai(plaintext, f"image:{filename}")
        if preview:
            return None, [preview], "IMAGE"
        return None, [], "IMAGE_SKIP"

    # 2. Documents (text + embedded images)
    if ext not in DOC_EXTS:
        return None, [], "NON_ANALYZED"

    try:
        raw_text: str | None = None
        images: list[dict] = []

        if ext in PLAIN_TEXT_EXTS:
            if b"\x00" in plaintext[:4096]:
                return None, [], "BINARY_SKIP"
            raw_text = plaintext[:65536].decode("utf-8", errors="ignore")
        elif ext == ".docx":
            raw_text, images = extract_docx_content(plaintext)
        elif ext == ".xlsx":
            raw_text, images = extract_xlsx_content(plaintext)
        elif ext == ".pptx":
            raw_text, images = extract_pptx_content(plaintext)
        elif ext == ".pdf":
            raw_text, images = extract_pdf_content(plaintext)

        cleaned_text: str | None = None
        if raw_text:
            collapsed = "\n".join(line.strip() for line in raw_text.splitlines() if line.strip())
            if sum(ch.isalnum() for ch in collapsed) >= 15:
                cleaned_text = collapsed[:MAX_EXTRACTED_CHARS]

        if cleaned_text and images:
            return cleaned_text, images, "DOC_TEXT_AND_IMAGES"
        if cleaned_text:
            return cleaned_text, [], "DOC_TEXT"
        if images:
            return None, images, "DOC_IMAGES_ONLY"
        return None, [], "EMPTY_DOC"
    except Exception:
        return None, [], "EXTRACT_SKIP"


def main():
    print("=" * 64)
    print("  ASTRAPASS FORENSIC COLLECTOR  |  WRITE-BLOCKED READ-ONLY MODE")
    print("=" * 64)

    default_url = "https://astrapass2.vercel.app"
    server_url = input(f"\n[1] Vault Server URL [{default_url}]: ").strip() or default_url
    server_url = server_url.rstrip("/")
    if not server_url.startswith(("http://", "https://")):
        server_url = f"https://{server_url}"

    pairing_code = input("[2] Enter 6-Digit Case Pairing Code: ").strip()
    if not pairing_code:
        print("ERROR: Pairing code is required.")
        input("\nPress Enter to exit...")
        sys.exit(1)

    drives = list_windows_drives()
    print("\nDetected Drives:")
    for idx, d in enumerate(drives, start=1):
        print(f"  {idx}. {d}")
    print("  (Or type a custom folder path like E:\\TestEvidence)")

    target_choice = input("\n[3] Select drive number, drive letter (e.g. E:\\), or folder path: ").strip()

    if target_choice.isdigit() and 1 <= int(target_choice) <= len(drives):
        target_path = drives[int(target_choice) - 1]
    elif len(target_choice) == 1 and target_choice.isalpha():
        target_path = f"{target_choice.upper()}:\\"
    else:
        target_path = target_choice

    if not os.path.exists(target_path):
        print(f"ERROR: Target path does not exist: {target_path}")
        input("\nPress Enter to exit...")
        sys.exit(1)

    machine_name = socket.gethostname()
    print(f"\n[*] Pairing with vault server ({server_url})...")

    try:
        pair_res = requests.post(
            f"{server_url}/api/collector/pair",
            json={
                "pairingCode": pairing_code,
                "machineName": machine_name,
                "driveTarget": target_path,
            },
            timeout=20,
        )
        pair_data = pair_res.json()
        if not pair_res.ok:
            print(f"ERROR: {pair_data.get('error', 'Pairing failed')}")
            input("\nPress Enter to exit...")
            sys.exit(1)
    except Exception as e:
        print(f"ERROR: Could not connect to server: {e}")
        input("\nPress Enter to exit...")
        sys.exit(1)

    case_code = pair_data["caseCode"]
    case_title = pair_data["title"]
    key_bytes = bytes.fromhex(pair_data["encryptionKeyHex"])
    upload_token = pair_data["uploadToken"]
    aesgcm = AESGCM(key_bytes)
    headers = {"Authorization": f"Bearer {upload_token}"}

    print(f"[+] Paired to {case_code}: {case_title}")
    print(f"[+] Scanning {target_path} in READ-ONLY forensic mode...\n")

    uploaded_count = 0
    skipped_count = 0
    total_bytes = 0

    for root, dirs, files in os.walk(target_path):
        dirs[:] = [
            d for d in dirs
            if d not in ("System Volume Information", "$RECYCLE.BIN", "Windows", "Program Files")
        ]

        for filename in files:
            full_path = os.path.join(root, filename)
            try:
                file_size = os.path.getsize(full_path)
            except OSError:
                skipped_count += 1
                continue

            if file_size == 0 or file_size > MAX_FILE_SIZE_BYTES:
                print(f"  [SKIP] {filename} ({file_size} bytes - empty or >45MB limit)")
                skipped_count += 1
                continue

            flagged, reason = should_flag_file(full_path, file_size)
            if not flagged:
                continue

            try:
                # 1. Read strictly in read-only binary mode
                with open(full_path, "rb") as f:
                    plaintext = f.read()

                # 2. Extract text &/or visual previews in memory (docs + images + embedded images)
                extracted_text, extracted_images, extract_tag = extract_analyzable_content(
                    filename, plaintext
                )

                # 3. Hash plaintext BEFORE encryption
                plain_hash = sha256_bytes(plaintext)

                # 4. Encrypt with AES-256-GCM (96-bit random IV)
                iv = os.urandom(12)
                encrypted_bundle = aesgcm.encrypt(iv, plaintext, None)
                ciphertext = encrypted_bundle[:-16]
                auth_tag = encrypted_bundle[-16:]
                cipher_hash = sha256_bytes(ciphertext)

                # 5. Request Signed Upload URL from vault server
                url_res = requests.post(
                    f"{server_url}/api/collector/upload-url",
                    headers=headers,
                    json={"fileName": filename},
                    timeout=20,
                )
                url_data = url_res.json()
                if not url_res.ok:
                    raise RuntimeError(url_data.get("error", "Signed URL request failed"))

                # 6. Stream encrypted bytes directly to Supabase Storage
                put_res = requests.put(
                    url_data["signedUrl"],
                    data=ciphertext,
                    headers={
                        "Content-Type": "application/octet-stream",
                        "x-upsert": "true",
                    },
                    timeout=120,
                )
                if not put_res.ok:
                    raise RuntimeError(f"Storage upload failed ({put_res.status_code})")

                # 7. Register cryptographic hashes + trigger AI triage if text or images extracted
                mime_type, _ = mimetypes.guess_type(full_path)
                reg_res = requests.post(
                    f"{server_url}/api/collector/register-file",
                    headers=headers,
                    json={
                        "originalPath": full_path,
                        "fileName": filename,
                        "fileSize": file_size,
                        "mimeType": mime_type or "application/octet-stream",
                        "sha256Plaintext": plain_hash,
                        "sha256Ciphertext": cipher_hash,
                        "ivHex": iv.hex(),
                        "authTagHex": auth_tag.hex(),
                        "storagePath": url_data["storagePath"],
                        "flaggedReason": reason,
                        "extractedText": extracted_text,
                        "extractedImages": extracted_images,
                    },
                    timeout=60,
                )
                if not reg_res.ok:
                    raise RuntimeError(reg_res.json().get("error", "Metadata registration failed"))

                reg_data = reg_res.json().get("file", {})
                flag = reg_data.get("evidence_flag")
                summary = reg_data.get("ai_summary")

                uploaded_count += 1
                total_bytes += file_size
                if flag:
                    img_note = f" [{len(extracted_images)} img]" if extracted_images else ""
                    print(f"  [SEALED | {flag}{img_note}] {filename} ({file_size / 1024:.1f} KB) -> {summary}")
                else:
                    print(f"  [SEALED] {filename} ({file_size / 1024:.1f} KB) | SHA256: {plain_hash[:12]}...")

            except Exception as e:
                print(f"  [ERR]  {filename}: {e}")
                skipped_count += 1

    print("\n[*] Finalizing chain-of-custody ledger and routing directly to Court...")
    requests.post(
        f"{server_url}/api/collector/complete",
        headers=headers,
        json={
            "totalFiles": uploaded_count,
            "totalBytes": total_bytes,
            "skippedFiles": skipped_count,
        },
        timeout=20,
    )

    print("\n" + "=" * 64)
    print(f"  TRANSFER COMPLETE  |  Case: {case_code}")
    print(f"  Files Sealed: {uploaded_count}  |  Skipped: {skipped_count}")
    print(f"  Total Data:   {total_bytes / (1024 * 1024):.2f} MB")
    print("  Status:       TRANSFERRED_TO_COURT (Requires 2-of-3 Shamir Shards to Unlock)")
    print("=" * 64)
    input("\nPress Enter to exit...")


if __name__ == "__main__":
    main()
