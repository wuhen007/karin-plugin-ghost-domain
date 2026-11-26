/** SQLite 存档层：schema 与 Python 版一致，驱动改用 node:sqlite（零原生依赖）。 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type { ActionResult, Identity } from '../core/models.ts'

const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (file: string) => any }

const SCHEMA_VERSION = 1
const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
    profile_id TEXT PRIMARY KEY,
    adapter_id TEXT NOT NULL,
    adapter_name TEXT NOT NULL,
    user_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    UNIQUE (adapter_id, user_id)
);
CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    invite_code TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('solo', 'party')),
    domain_id TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    pack_version TEXT NOT NULL,
    adapter_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    leader_profile_id TEXT NOT NULL REFERENCES profiles(profile_id),
    status TEXT NOT NULL CHECK (status IN ('lobby', 'active', 'abandoned', 'ended')),
    version INTEGER NOT NULL DEFAULT 1,
    state_json TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS run_members (
    run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES profiles(profile_id),
    adapter_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('leader', 'member')),
    is_ready INTEGER NOT NULL DEFAULT 0 CHECK (is_ready IN (0, 1)),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    joined_at REAL NOT NULL,
    PRIMARY KEY (run_id, profile_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_run_per_user
    ON run_members(adapter_id, user_id) WHERE is_active = 1;
CREATE INDEX IF NOT EXISTS run_members_by_user
    ON run_members(adapter_id, user_id, is_active);
CREATE INDEX IF NOT EXISTS runs_by_group_status
    ON runs(group_id, status, created_at);
CREATE TABLE IF NOT EXISTS pending_actions (
    action_id TEXT PRIMARY KEY,
    adapter_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    action TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    expires_at REAL NOT NULL,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS action_receipts (
    action_id TEXT PRIMARY KEY,
    adapter_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at REAL NOT NULL
);
`

export class RepositoryError extends Error {}

const now = (): number => Date.now() / 1000

export class GameRepository {
  readonly databasePath: string
  readonly db: any

  constructor(databasePath: string) {
    this.databasePath = databasePath
    fs.mkdirSync(path.dirname(databasePath), { recursive: true })
    this.db = new DatabaseSync(databasePath)
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA busy_timeout = 5000')
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (version > SCHEMA_VERSION) throw new RepositoryError(`database schema ${version} is newer than supported ${SCHEMA_VERSION}`)
    this.db.exec(SCHEMA)
    this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }

  transaction<T>(fn: (db: any) => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn(this.db)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  ensureProfile(identity: Identity): [Record<string, any>, boolean] {
    return this.transaction(db => this.ensureProfileIn(db, identity))
  }

  ensureProfileIn(db: any, identity: Identity): [Record<string, any>, boolean] {
    const row = db.prepare('SELECT * FROM profiles WHERE adapter_id = ? AND user_id = ?').get(identity.botId, identity.userId)
    if (row) return [this.profileDict(row), false]
    const profileId = crypto.randomUUID().replace(/-/g, '')
    const payload = { recruitment_status: 'pending', owned_ghost_ids: [], discovered_rules: [] }
    db.prepare(
      'INSERT INTO profiles(profile_id, adapter_id, adapter_name, user_id, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(profileId, identity.botId, identity.adapter, identity.userId, dump(payload), now(), now())
    return [this.profileDict(db.prepare('SELECT * FROM profiles WHERE profile_id = ?').get(profileId)), true]
  }

  getProfile(identity: Identity): Record<string, any> | null {
    const row = this.db.prepare('SELECT * FROM profiles WHERE adapter_id = ? AND user_id = ?').get(identity.botId, identity.userId)
    return row ? this.profileDict(row) : null
  }

  profileIn(db: any, identity: Identity): Record<string, any> | null {
    const row = db.prepare('SELECT * FROM profiles WHERE adapter_id = ? AND user_id = ?').get(identity.botId, identity.userId)
    if (!row) return null
    return {
      profile_id: row.profile_id,
      adapter_id: row.adapter_id,
      adapter_name: row.adapter_name,
      user_id: row.user_id,
      payload: JSON.parse(row.payload_json),
      created_at: row.created_at
    }
  }

  getActiveRun(identity: Identity): Record<string, any> | null {
    return this.activeRunIn(this.db, identity)
  }

  activeRunIn(db: any, identity: Identity): Record<string, any> | null {
    const row = db
      .prepare(
        "SELECT r.run_id FROM runs r JOIN run_members m ON m.run_id = r.run_id WHERE m.adapter_id = ? AND m.user_id = ? AND m.is_active = 1 AND r.status IN ('lobby','active') LIMIT 1"
      )
      .get(identity.botId, identity.userId)
    return row ? this.runSnapshotIn(db, row.run_id) : null
  }

  runSnapshot(runId: string): Record<string, any> | null {
    return this.runSnapshotIn(this.db, runId)
  }

  runSnapshotIn(db: any, runId: string): Record<string, any> | null {
    const run = db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId)
    if (!run) return null
    const members: any[] = db
      .prepare('SELECT profile_id, user_id, role, is_ready, is_active FROM run_members WHERE run_id = ? ORDER BY joined_at, user_id')
      .all(runId)
    const active = members.filter(member => member.is_active)
    return {
      run_id: run.run_id,
      invite_code: run.invite_code,
      kind: run.kind,
      domain_id: run.domain_id,
      pack_id: run.pack_id,
      pack_version: run.pack_version,
      adapter_id: run.adapter_id,
      group_id: run.group_id,
      leader_profile_id: run.leader_profile_id,
      status: run.status,
      version: run.version,
      created_at: run.created_at,
      updated_at: run.updated_at,
      member_count: active.length,
      ready_count: active.filter(member => member.is_ready).length,
      members: active,
      state: JSON.parse(run.state_json)
    }
  }

  findGroupLobbies(groupId: string, adapterId: string, inviteCode = ''): Record<string, any>[] {
    let sql = "SELECT run_id FROM runs WHERE group_id = ? AND adapter_id = ? AND kind = 'party' AND status = 'lobby'"
    const params: any[] = [groupId, adapterId]
    if (inviteCode) {
      sql += ' AND invite_code = ?'
      params.push(inviteCode.trim().toUpperCase())
    }
    sql += ' ORDER BY created_at'
    return this.db.prepare(sql).all(...params)
      .map((row: any) => this.runSnapshotIn(this.db, row.run_id))
      .filter(Boolean)
  }

  issueAction(identity: Identity, action: string, payload: Record<string, any>, ttlSeconds = 900, actionId?: string): string {
    const privateSolo = new Set(['select_solo', 'solo_action', 'confirm_abandon_solo', 'confirm_abandon_solo'])
    if (!identity.groupId && !privateSolo.has(action)) throw new RepositoryError('this game action requires a group context')
    const id = actionId ?? crypto.randomUUID().replace(/-/g, '')
    const stored = { ...payload, _expected_identity: { adapter_id: identity.botId, user_id: identity.userId, group_id: identity.groupId } }
    this.db
      .prepare(
        'INSERT INTO pending_actions(action_id, adapter_id, user_id, group_id, action, payload_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(action_id) DO NOTHING'
      )
      .run(id, identity.botId, identity.userId, identity.groupId, action, dump(stored), now() + Math.max(1, ttlSeconds), now())
    return id
  }

  lookupAction(identity: Identity, actionId: string): Record<string, any> | ActionResult {
    const receipt = this.db.prepare('SELECT adapter_id, user_id, group_id, result_json FROM action_receipts WHERE action_id = ?').get(actionId)
    if (receipt) {
      if (!sameScope(receipt, identity)) return { ok: false, message: '这个按钮不属于你或当前群聊。' }
      const result = JSON.parse(receipt.result_json)
      return { ok: Boolean(result.ok), message: result.message, payload: result.payload ?? {}, replayed: true }
    }
    const pending = this.db.prepare('SELECT * FROM pending_actions WHERE action_id = ?').get(actionId)
    if (!pending) return { ok: false, message: '按钮已失效，请使用文字指令重新操作。' }
    if (!sameScope(pending, identity)) return { ok: false, message: '这个按钮不属于你或当前群聊。' }
    if (pending.expires_at < now()) return { ok: false, message: '按钮已过期，请使用文字指令重新操作。' }
    const payload = JSON.parse(pending.payload_json)
    const expected = payload._expected_identity
    delete payload._expected_identity
    if (!expected || expected.adapter_id !== identity.botId || expected.user_id !== identity.userId || expected.group_id !== identity.groupId) {
      return { ok: false, message: '按钮上下文不匹配，请使用文字指令重新操作。' }
    }
    return { action: pending.action, payload }
  }

  performAction(
    identity: Identity,
    actionId: string,
    expectedAction: string,
    handler: (db: any, payload: Record<string, any>) => ActionResult
  ): ActionResult {
    return this.transaction(db => {
      const receipt = db.prepare('SELECT adapter_id, user_id, group_id, result_json FROM action_receipts WHERE action_id = ?').get(actionId)
      if (receipt) {
        if (!sameScope(receipt, identity)) return { ok: false, message: '这个按钮不属于你或当前群聊。' }
        const result = JSON.parse(receipt.result_json)
        return { ok: Boolean(result.ok), message: result.message, payload: result.payload ?? {}, replayed: true }
      }
      const pending = db.prepare('SELECT * FROM pending_actions WHERE action_id = ?').get(actionId)
      if (!pending) return { ok: false, message: '按钮已失效，请使用文字指令重新操作。' }
      if (!sameScope(pending, identity)) return { ok: false, message: '这个按钮不属于你或当前群聊。' }
      if (pending.expires_at < now()) {
        db.prepare('DELETE FROM pending_actions WHERE action_id = ?').run(actionId)
        return { ok: false, message: '按钮已过期，请使用文字指令重新操作。' }
      }
      if (pending.action !== expectedAction) return { ok: false, message: '按钮动作不匹配。' }
      const payload = JSON.parse(pending.payload_json)
      const expected = payload._expected_identity
      delete payload._expected_identity
      if (!expected || expected.adapter_id !== identity.botId || expected.user_id !== identity.userId || expected.group_id !== identity.groupId) {
        return { ok: false, message: '按钮上下文不匹配，请使用文字指令重新操作。' }
      }

      db.exec('SAVEPOINT action_mutation')
      let result: ActionResult
      try {
        result = handler(db, payload)
      } catch (error) {
        db.exec('ROLLBACK TO action_mutation')
        db.exec('RELEASE action_mutation')
        if (error instanceof RepositoryError) return { ok: false, message: error.message }
        return { ok: false, message: '状态已变化，请重新查看副本状态后操作。' }
      }
      if (!result.ok) {
        db.exec('ROLLBACK TO action_mutation')
        db.exec('RELEASE action_mutation')
        return result
      }
      db.exec('RELEASE action_mutation')
      db.prepare('DELETE FROM pending_actions WHERE action_id = ?').run(actionId)
      db.prepare(
        'INSERT INTO action_receipts(action_id, adapter_id, user_id, group_id, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(actionId, identity.botId, identity.userId, identity.groupId, dump({ ok: result.ok, message: result.message, payload: result.payload ?? {} }), now())
      return result
    })
  }

  createRunIn(
    db: any,
    identity: Identity,
    profileId: string,
    kind: string,
    domainId: string,
    packId: string,
    packVersion: string,
    status: string,
    initialState: Record<string, any> = {}
  ): Record<string, any> {
    const runId = crypto.randomUUID().replace(/-/g, '')
    const inviteCode = crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()
    db.prepare(
      'INSERT INTO runs(run_id, invite_code, kind, domain_id, pack_id, pack_version, adapter_id, group_id, leader_profile_id, status, version, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)'
    ).run(runId, inviteCode, kind, domainId, packId, packVersion, identity.botId, identity.groupId, profileId, status, dump(initialState), now(), now())
    db.prepare(
      "INSERT INTO run_members(run_id, profile_id, adapter_id, user_id, role, is_ready, is_active, joined_at) VALUES (?, ?, ?, ?, 'leader', 0, 1, ?)"
    ).run(runId, profileId, identity.botId, identity.userId, now())
    return this.runSnapshotIn(db, runId) ?? {}
  }

  saveRunStateIn(db: any, runId: string, expectedVersion: number, state: Record<string, any>, status?: string): number {
    if (status && !['lobby', 'active', 'abandoned', 'ended'].includes(status)) throw new RepositoryError(`invalid run status ${status}`)
    let sql = 'UPDATE runs SET state_json = ?, version = version + 1, updated_at = ?'
    const params: any[] = [dump(state), now()]
    if (status) {
      sql += ', status = ?'
      params.push(status)
    }
    params.push(runId, expectedVersion)
    const result = db.prepare(`${sql} WHERE run_id = ? AND version = ?`).run(...params)
    if (Number(result.changes) !== 1) throw new RepositoryError('副本状态已变化，请重新查看后再操作。')
    return expectedVersion + 1
  }

  saveProfilePayloadIn(db: any, profileId: string, payload: Record<string, any>): void {
    const result = db.prepare('UPDATE profiles SET payload_json = ?, updated_at = ? WHERE profile_id = ?').run(dump(payload), now(), profileId)
    if (Number(result.changes) !== 1) throw new RepositoryError('个人档案不存在，无法保存进度。')
  }

  // ==================== 管理指令支持 ====================

  /** 进行中的副本（lobby / active），按最近活动排序 */
  listActiveRuns(limit = 20, adapterId = ''): Record<string, any>[] {
    const sql = adapterId
      ? "SELECT run_id FROM runs WHERE status IN ('lobby','active') AND adapter_id = ? ORDER BY updated_at DESC LIMIT ?"
      : "SELECT run_id FROM runs WHERE status IN ('lobby','active') ORDER BY updated_at DESC LIMIT ?"
    const rows = adapterId ? this.db.prepare(sql).all(adapterId, limit) : this.db.prepare(sql).all(limit)
    return rows.map((row: any) => this.runSnapshotIn(this.db, row.run_id)).filter(Boolean)
  }

  /** 按 run_id 前缀查进行中的副本（管理指令里手输 8 位即可） */
  findActiveRunsByPrefix(prefix: string): Record<string, any>[] {
    const value = prefix.trim().toLowerCase()
    if (!value) return []
    const rows = this.db
      .prepare("SELECT run_id FROM runs WHERE status IN ('lobby','active') AND lower(run_id) LIKE ? ORDER BY updated_at DESC")
      .all(`${value}%`)
    return rows.map((row: any) => this.runSnapshotIn(this.db, row.run_id)).filter(Boolean)
  }

  /** 强制结束副本：释放所有成员的「进行中」占用，副本置为 abandoned/ended */
  forceEndRun(runId: string, status: 'abandoned' | 'ended' = 'abandoned'): Record<string, any> {
    return this.transaction(db => {
      const snapshot = this.runSnapshotIn(db, runId)
      if (!snapshot) throw new RepositoryError('副本不存在。')
      if (!['lobby', 'active'].includes(snapshot.status)) throw new RepositoryError('该副本已经结束。')
      db.prepare('UPDATE runs SET status = ?, version = version + 1, updated_at = ? WHERE run_id = ?').run(status, now(), runId)
      db.prepare('UPDATE run_members SET is_active = 0 WHERE run_id = ?').run(runId)
      return { ...snapshot, status }
    })
  }

  /** 运营统计：档案 / 副本 / 进行中 / 待处理按钮 / 回执 */
  stats(): { profiles: number; runs: number; activeRuns: number; pending: number; receipts: number } {
    const one = (sql: string): number => Number(this.db.prepare(sql).get()?.n ?? 0)
    return {
      profiles: one('SELECT COUNT(*) AS n FROM profiles'),
      runs: one('SELECT COUNT(*) AS n FROM runs'),
      activeRuns: one("SELECT COUNT(*) AS n FROM runs WHERE status IN ('lobby','active')"),
      pending: one('SELECT COUNT(*) AS n FROM pending_actions'),
      receipts: one('SELECT COUNT(*) AS n FROM action_receipts')
    }
  }

  /** 清理过期按钮与旧回执，返回删除条数 */
  pruneActions(receiptDays = 7): { pending: number; receipts: number } {
    return this.transaction(db => {
      const pending = db.prepare('DELETE FROM pending_actions WHERE expires_at < ?').run(now())
      const receipts = db.prepare('DELETE FROM action_receipts WHERE created_at < ?').run(now() - receiptDays * 86400)
      return { pending: Number(pending.changes ?? 0), receipts: Number(receipts.changes ?? 0) }
    })
  }

  private profileDict(row: any): Record<string, any> {
    return {
      profile_id: row.profile_id,
      adapter_id: row.adapter_id,
      adapter_name: row.adapter_name,
      user_id: row.user_id,
      payload: JSON.parse(row.payload_json),
      created_at: row.created_at
    }
  }
}

function sameScope(row: any, identity: Identity): boolean {
  return row.adapter_id === identity.botId && row.user_id === identity.userId && row.group_id === identity.groupId
}

function dump(value: unknown): string {
  return JSON.stringify(value)
}
