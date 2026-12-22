import crypto from 'crypto';
import secrets from 'secrets.js-grempe';
import { supabaseAdmin } from './supabase';

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * Generates a 256-bit AES master key and splits it into 3 Shamir shards (2-of-3 threshold).
 */
export function generateCaseMasterKey() {
  const masterKeyHex = crypto.randomBytes(32).toString('hex'); // 256-bit key
  const masterKeyHash = sha256Hex(masterKeyHex);
  const shards = secrets.share(masterKeyHex, 3, 2); // 3 shards, 2 required to unlock

  return {
    masterKeyHex,
    masterKeyHash,
    shards: {
      officer: shards[0],
      cyber: shards[1],
      court: shards[2],
    },
  };
}

/**
 * Reconstructs the 256-bit AES key from any 2 valid shards.
 */
export function reconstructMasterKey(shardList: string[]): string {
  return secrets.combine(shardList);
}

/**
 * Appends a tamper-evident, hash-chained entry to custody_logs.
 */
export async function appendCustodyLog(params: {
  caseId: string;
  actorName: string;
  actorRole: string;
  action: string;
  details?: Record<string, unknown>;
}) {
  const { data: lastLog } = await supabaseAdmin
    .from('custody_logs')
    .select('log_hash')
    .eq('case_id', params.caseId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const prevLogHash = lastLog?.log_hash || 'GENESIS_BLOCK_0000000000000000';
  const payload = JSON.stringify({
    caseId: params.caseId,
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: params.action,
    details: params.details || {},
    prevLogHash,
    ts: new Date().toISOString(),
  });

  const logHash = sha256Hex(payload);

  const { error } = await supabaseAdmin.from('custody_logs').insert({
    case_id: params.caseId,
    actor_name: params.actorName,
    actor_role: params.actorRole,
    action: params.action,
    details: params.details || {},
    prev_log_hash: prevLogHash,
    log_hash: logHash,
  });

  if (error) {
    console.error('Custody log error:', error);
  }
}
