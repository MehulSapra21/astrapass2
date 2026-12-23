import io
import os
import sys
import socket
import hashlib
import mimetypes
import string
import zipfile
import xml.etree.ElementTree as ET
import requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

# Supabase Free Tier max single object size is 50 MB; keep a safe 45 MB cap per file
MAX_FILE_SIZE_BYTES = 45 * 1024 * 1024
MAX_EXTRACTED_CHARS = 4000

PLAIN_TEXT_EXTS = {
    ".txt", ".md", ".csv", ".tsv", ".log", ".json", ".xml",
    ".yaml", ".yml", ".ini", ".cfg", ".sql", ".html", ".htm",
}
DOC_EXTS = PLAIN_TEXT_EXTS | {".docx", ".xlsx", ".pdf"}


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


def extract_docx_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        if "word/document.xml" not in zf.namelist():
            return ""
        root = ET.fromstring(zf.read("word/document.xml"))
    paragraphs = []
    for p in root.iter():
        if p.tag.endswith("}p"):
            chunks = [n.text for n in p.iter() if n.tag.endswith("}t") and n.text]
            if chunks:
                paragraphs.append("".join(chunks))
    return "\n".join(paragraphs)


def extract_xlsx_text(data: bytes) -> str:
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
        lines: list[str] = []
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
    return "\n".join(lines)


def extract_pdf_text(data: bytes) -> str | None:
    try:
        from pypdf import PdfReader
    except ImportError:
        return None

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            return None
        chunks: list[str] = []
        for page in reader.pages[:15]:
            page_text = page.extract_text() or ""
            if page_text.strip():
                chunks.append(page_text.strip())
            if sum(len(c) for c in chunks) >= MAX_EXTRACTED_CHARS:
                break
        combined = "\n".join(chunks).strip()
        # Handle image-only / scanned PDFs cleanly (no selectable text)
        alnum_count = sum(ch.isalnum() for ch in combined)
        if alnum_count < 15:
            return None
        return combined
    except Exception:
        return None


def extract_document_text(filename: str, plaintext: bytes) -> tuple[str | None, str]:
    """
    Extracts readable text in-memory ONLY for text/word/excel/pdf files.
    Returns (extracted_text_or_None, status_tag).
    Images, videos, binaries, and image-only PDFs return (None, ...) so they
    upload cleanly with no description and remain downloadable on the Court side.
    """
    ext = os.path.splitext(filename)[1].lower()
    if ext not in DOC_EXTS:
        return None, "NON_DOC"

    try:
        raw_text: str | None = None
        if ext in PLAIN_TEXT_EXTS:
            # Skip binary files masquerading with text extensions
            if b"\x00" in plaintext[:4096]:
                return None, "BINARY_SKIP"
            raw_text = plaintext[:65536].decode("utf-8", errors="ignore")
        elif ext == ".docx":
            raw_text = extract_docx_text(plaintext)
        elif ext == ".xlsx":
            raw_text = extract_xlsx_text(plaintext)
        elif ext == ".pdf":
            raw_text = extract_pdf_text(plaintext)
            if raw_text is None:
                return None, "IMAGE_ONLY_PDF"

        if not raw_text:
            return None, "EMPTY_DOC"

        cleaned = "\n".join(line.strip() for line in raw_text.splitlines() if line.strip())
        if sum(ch.isalnum() for ch in cleaned) < 15:
            return None, "EMPTY_DOC"

        return cleaned[:MAX_EXTRACTED_CHARS], "TEXT_EXTRACTED"
    except Exception:
        return None, "EXTRACT_SKIP"


def main():
    print("=" * 64)
    print("  ASTRAPASS FORENSIC COLLECTOR  |  WRITE-BLOCKED READ-ONLY MODE")
    print("=" * 64)

    default_url = "http://localhost:3000"
    server_url = input(f"\n[1] Vault Server URL [{default_url}]: ").strip() or default_url
    server_url = server_url.rstrip("/")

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

                # 2. Extract text in memory ONLY for text/word/excel/searchable PDFs
                extracted_text, extract_tag = extract_document_text(filename, plaintext)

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

                # 7. Register cryptographic hashes + trigger AI triage if document text exists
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
                    },
                    timeout=45,
                )
                if not reg_res.ok:
                    raise RuntimeError(reg_res.json().get("error", "Metadata registration failed"))

                reg_data = reg_res.json().get("file", {})
                flag = reg_data.get("evidence_flag")
                summary = reg_data.get("ai_summary")

                uploaded_count += 1
                total_bytes += file_size
                if flag:
                    print(f"  [SEALED | {flag}] {filename} ({file_size / 1024:.1f} KB) -> {summary}")
                elif extract_tag == "IMAGE_ONLY_PDF":
                    print(f"  [SEALED | IMAGE-PDF] {filename} ({file_size / 1024:.1f} KB) | SHA256: {plain_hash[:12]}...")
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
