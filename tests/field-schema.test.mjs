import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(process.cwd(), 'db', '009_field_core.sql')

describe('SiDANDI Field Phase 1 — Static Schema Guard db/009_field_core.sql (v2.1)', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8')
  const lower = sql.toLowerCase()

  it('bersifat 100% non-destruktif (tanpa DROP TABLE, DROP COLUMN, TRUNCATE, atau DELETE)', () => {
    assert.doesNotMatch(lower, /\bdrop\s+table\b/)
    assert.doesNotMatch(lower, /\bdrop\s+column\b/)
    assert.doesNotMatch(lower, /\btruncate\b/)
    assert.doesNotMatch(lower, /\bdelete\s+from\b/)
  })

  it('memperluas accounts, projects, dan sessions secara idempotent lengkap dengan CHECK constraints', () => {
    assert.match(lower, /alter\s+table\s+if\s+exists\s+accounts[\s\S]*add\s+column\s+if\s+not\s+exists\s+employee_id\s+integer\s+references\s+employees\s*\(id\)\s+on\s+delete\s+set\s+null/)
    assert.match(lower, /create\s+unique\s+index\s+if\s+not\s+exists\s+accounts_employee_id_uidx/)
    assert.match(lower, /alter\s+table\s+if\s+exists\s+projects[\s\S]*add\s+column\s+if\s+not\s+exists\s+timezone\s+varchar\(40\)/)
    assert.match(lower, /projects_site_lat_chk[\s\S]*site_lat\s*>=\s*-90\s+and\s+site_lat\s*<=\s*90/)
    assert.match(lower, /projects_site_lng_chk[\s\S]*site_lng\s*>=\s*-180\s+and\s+site_lng\s*<=\s*180/)
    assert.match(lower, /projects_geofence_radius_chk[\s\S]*geofence_radius_m\s*>=\s*25\s+and\s+geofence_radius_m\s*<=\s*10000/)
    assert.match(lower, /projects_date_range_chk[\s\S]*end_date\s*>=\s*start_date/)
    assert.match(lower, /alter\s+table\s+if\s+exists\s+sessions[\s\S]*add\s+column\s+if\s+not\s+exists\s+refresh_hash\s+varchar\(128\)/)
    assert.match(lower, /create\s+unique\s+index\s+if\s+not\s+exists\s+sessions_refresh_hash_uidx/)
  })

  it('membuat seluruh 7 tabel inti Field lengkap dengan Row Level Security (RLS)', () => {
    const tables = [
      'project_assignments',
      'field_media',
      'attendances',
      'timesheets',
      'timesheet_entries',
      'approvals',
      'sync_logs',
    ]
    for (const tbl of tables) {
      assert.match(
        lower,
        new RegExp(`create\\s+table\\s+if\\s+not\\s+exists\\s+${tbl}\\b`),
        `Tabel ${tbl} harus dibuat dengan CREATE TABLE IF NOT EXISTS`
      )
      assert.match(
        lower,
        new RegExp(`alter\\s+table\\s+${tbl}\\s+enable\\s+row\\s+level\\s+security`),
        `Tabel ${tbl} wajib mengaktifkan RLS`
      )
    }
  })

  it('menerapkan composite FK (assignment_id, company_id, employee_id) pada attendances & timesheets (AUD-06)', () => {
    assert.match(lower, /constraint\s+project_assignments_id_company_emp_uk\s+unique\s*\(\s*id\s*,\s*company_id\s*,\s*employee_id\s*\)/)
    assert.match(lower, /constraint\s+attendances_assignment_scope_fk[\s\S]*foreign\s+key\s*\(\s*assignment_id\s*,\s*company_id\s*,\s*employee_id\s*\)[\s\S]*references\s+project_assignments\s*\(\s*id\s*,\s*company_id\s*,\s*employee_id\s*\)\s+on\s+delete\s+restrict/)
    assert.match(lower, /constraint\s+timesheets_assignment_scope_fk[\s\S]*foreign\s+key\s*\(\s*assignment_id\s*,\s*company_id\s*,\s*employee_id\s*\)[\s\S]*references\s+project_assignments\s*\(\s*id\s*,\s*company_id\s*,\s*employee_id\s*\)\s+on\s+delete\s+restrict/)
  })

  it('menerapkan kebijakan single-session, pairing check-out, dan open check-in index pada attendances (AUD-03, AUD-11)', () => {
    assert.match(lower, /create\s+unique\s+index\s+if\s+not\s+exists\s+attendances_daily_type_uidx/)
    assert.match(lower, /create\s+unique\s+index\s+if\s+not\s+exists\s+attendances_paired_check_in_uidx[\s\S]*where\s+paired_check_in_id\s+is\s+not\s+null/)
    assert.match(lower, /constraint\s+attendances_pairing_chk[\s\S]*attendance_type\s*=\s*'check_in'\s+and\s+paired_check_in_id\s+is\s+null[\s\S]*attendance_type\s*=\s*'check_out'\s+and\s+paired_check_in_id\s+is\s+not\s+null/)
    assert.match(lower, /create\s+index\s+if\s+not\s+exists\s+attendances_open_checkin_idx[\s\S]*where\s+attendance_type\s*=\s*'check_in'/)
  })

  it('menggunakan start_at/end_at timestamptz tanpa referensi skema lama start_time/end_time (AUD-02)', () => {
    assert.match(lower, /start_at\s+timestamptz\s+not\s+null/)
    assert.match(lower, /end_at\s+timestamptz\s+not\s+null/)
    assert.match(lower, /check\s*\(\s*end_at\s*>\s*start_at\s*\)/)
    assert.match(lower, /create\s+index\s+if\s+not\s+exists\s+timesheet_entries_ts_start_idx[\s\S]*\(\s*timesheet_id\s*,\s*start_at\s*\)/)
    assert.doesNotMatch(lower, /\bstart_time\b/)
    assert.doesNotMatch(lower, /\bend_time\b/)
  })

  it('menerapkan seluruh kolom wajib, FK, dan CHECK constraints v2.1 pada field_media, timesheets, approvals, dan sync_logs (AUD-01, AUD-05)', () => {
    assert.match(lower, /mime_type\s+varchar\(40\)\s+not\s+null[\s\S]*check\s*\(\s*mime_type\s+in\s*\(\s*'image\/jpeg'\s*,\s*'image\/webp'\s*\)\s*\)/)
    assert.match(lower, /attached_entity_type\s+varchar\(32\)[\s\S]*check\s*\(\s*attached_entity_type\s+is\s+null\s+or\s+attached_entity_type\s+in\s*\(\s*'attendance'\s*,\s*'timesheet_entry'\s*\)\s*\)/)
    assert.match(lower, /batch_period\s+varchar\(7\)\s+not\s+null\s+check\s*\(\s*batch_period\s*~\s*'\^\\d\{4\}-\\d\{2\}\$'\s*\)/)
    assert.match(lower, /submission_batch_id\s+uuid/)
    assert.match(lower, /create\s+index\s+if\s+not\s+exists\s+timesheets_submission_batch_idx[\s\S]*where\s+submission_batch_id\s+is\s+not\s+null/)
    assert.match(lower, /approved_by\s+text\s+references\s+accounts\s*\(username\)\s+on\s+delete\s+set\s+null/)
    assert.match(lower, /description\s+text\s+not\s+null\s+check\s*\(\s*length\(trim\(description\)\)\s*>\s*0\s*\)/)
    assert.match(lower, /create\s+table\s+if\s+not\s+exists\s+approvals[\s\S]*revision_no\s+integer\s+not\s+null\s+default\s+1\s+check\s*\(\s*revision_no\s*>=\s*1\s*\)/)
    assert.match(lower, /create\s+table\s+if\s+not\s+exists\s+sync_logs[\s\S]*payload_hash\s+varchar\(64\)\s+not\s+null[\s\S]*target_entity_id\s+uuid/)
  })

  it('migration 010 mencabut seluruh privilege tabel Field dari anon, authenticated, dan public secara non-destruktif', () => {
    const mig010Path = path.resolve(process.cwd(), 'db', '010_field_privilege_hardening.sql')
    const sql010 = fs.readFileSync(mig010Path, 'utf8').replace(/--[^\n]*/g, '').toLowerCase()
    assert.doesNotMatch(sql010, /\bdrop\s+table\b/)
    assert.doesNotMatch(sql010, /\btruncate\b/)
    assert.doesNotMatch(sql010, /\bdelete\s+from\b/)
    assert.match(sql010, /revoke\s+all\s+on\s+table[\s\S]*from\s+anon/)
    assert.match(sql010, /revoke\s+all\s+on\s+table[\s\S]*from\s+authenticated/)
    assert.match(sql010, /revoke\s+all\s+on\s+table[\s\S]*from\s+public/)
    for (const tbl of [
      'project_assignments',
      'field_media',
      'attendances',
      'timesheets',
      'timesheet_entries',
      'approvals',
      'sync_logs',
    ]) {
      assert.match(sql010, new RegExp(`\\b${tbl}\\b`))
    }
  })

  it('migration 011 menambahkan field_role (varchar(32) NOT NULL DEFAULT tenaga_ahli + CHECK 3 role + partial index aktif) secara idempotent & non-destruktif (DEP-P2B-01)', () => {
    const mig011Path = path.resolve(process.cwd(), 'db', '011_field_assignment_role.sql')
    assert.equal(fs.existsSync(mig011Path), true, 'db/011_field_assignment_role.sql harus tersedia')
    const raw011 = fs.readFileSync(mig011Path, 'utf8')
    const sql011 = raw011.replace(/--[^\n]*/g, '').toLowerCase()

    // Non-destructive checks
    assert.doesNotMatch(sql011, /\bdrop\s+table\b/)
    assert.doesNotMatch(sql011, /\bdrop\s+column\b/)
    assert.doesNotMatch(sql011, /\btruncate\b/)
    assert.doesNotMatch(sql011, /\bdelete\s+from\b/)
    assert.doesNotMatch(sql011, /\bupdate\s+project_assignments\b/)

    // Idempotent column addition: varchar(32) NOT NULL DEFAULT 'tenaga_ahli'
    assert.match(
      sql011,
      /alter\s+table\s+if\s+exists\s+project_assignments[\s\S]*add\s+column\s+if\s+not\s+exists\s+field_role\s+varchar\(32\)\s+not\s+null\s+default\s+'tenaga_ahli'/
    )

    // Idempotent CHECK constraint for exactly the 3 allowed values
    assert.match(sql011, /if\s+not\s+exists[\s\S]*pg_constraint[\s\S]*project_assignments_field_role_chk/)
    assert.match(
      sql011,
      /add\s+constraint\s+project_assignments_field_role_chk[\s\S]*check\s*\(\s*field_role\s+in\s*\(\s*'supervisor_engineer'\s*,\s*'operator_komputer'\s*,\s*'tenaga_ahli'\s*\)\s*\)/
    )

    // Idempotent partial index on (project_id, field_role) WHERE status = 'active'
    assert.match(
      sql011,
      /create\s+index\s+if\s+not\s+exists\s+project_assignments_proj_field_role_idx[\s\S]*on\s+project_assignments\s*\(\s*project_id\s*,\s*field_role\s*\)[\s\S]*where\s+status\s*=\s*'active'/
    )

    // No rigid SQL coupling between field_role and supervisor_username, and no mutation of employees.jabatan or assignment_role
    assert.doesNotMatch(sql011, /\bsupervisor_username\b/)
    assert.doesNotMatch(sql011, /\bjabatan\b/)
    assert.doesNotMatch(sql011, /\bassignment_role\b/)
  })

  it('migration 012 menambahkan 11 kolom attendances, approvals.change_payload, 2 index, dan mematuhi D1–D3 secara non-destruktif (Gate 3.1)', () => {
    const mig012Path = path.resolve(process.cwd(), 'db', '012_attendance_contract_v2.sql')
    assert.equal(fs.existsSync(mig012Path), true, 'db/012_attendance_contract_v2.sql harus tersedia')
    const raw012 = fs.readFileSync(mig012Path, 'utf8')
    const sql012 = raw012.replace(/--[^\n]*/g, '').toLowerCase()

    // Non-destructive & zero mass backfill checks
    assert.doesNotMatch(sql012, /\bdrop\s+table\b/)
    assert.doesNotMatch(sql012, /\bdrop\s+column\b/)
    assert.doesNotMatch(sql012, /\bdrop\s+constraint\b/)
    assert.doesNotMatch(sql012, /\btruncate\b/)
    assert.doesNotMatch(sql012, /\bdelete\s+from\b/)
    assert.doesNotMatch(sql012, /\bupdate\s+attendances\b/)
    assert.doesNotMatch(sql012, /\bupdate\s+approvals\b/)

    // D1: supervisor_verified MUST NOT appear in SQL DDL
    assert.doesNotMatch(sql012, /supervisor_verified/)

    // Attendances 11 additive columns with exact defaults & nullability
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+attendance_method\s+varchar\(32\)\s+not\s+null\s+default\s+'legacy_unknown'/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+attendance_source\s+varchar\(32\)\s+not\s+null\s+default\s+'legacy_unknown'/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+verification_level\s+varchar\(32\)\s+not\s+null\s+default\s+'legacy_unknown'/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+review_status\s+varchar\(32\)\s+not\s+null\s+default\s+'legacy_recorded'/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+revision_no\s+integer\s+not\s+null\s+default\s+1/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+recorded_by\s+text\b/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+reviewed_by\s+text\b/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+reviewed_at\s+timestamptz\b/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+review_reason\s+text\b/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+source_reference\s+text\b/)
    assert.match(sql012, /add\s+column\s+if\s+not\s+exists\s+device_id\s+varchar\(80\)/)

    // Exact CHECK constraints & actor FKs ON DELETE RESTRICT
    assert.match(sql012, /attendances_attendance_method_chk[\s\S]*'legacy_unknown'[\s\S]*'biometric'[\s\S]*'digital_non_biometric'[\s\S]*'offline_fallback'[\s\S]*'traditional'/)
    assert.match(sql012, /attendances_attendance_source_chk[\s\S]*'legacy_unknown'[\s\S]*'field_pwa_online'[\s\S]*'field_pwa_offline_sync'[\s\S]*'supervisor_entry'[\s\S]*'admin_reconciliation'[\s\S]*'operator_proposal'[\s\S]*'paper_sheet_import'/)
    assert.match(sql012, /attendances_verification_level_chk[\s\S]*'legacy_unknown'[\s\S]*'authenticated_session'[\s\S]*'manual_recorded'[\s\S]*'biometric_verified'/)
    assert.match(sql012, /attendances_review_status_chk[\s\S]*'legacy_recorded'[\s\S]*'recorded_direct'[\s\S]*'auto_verified'[\s\S]*'pending'[\s\S]*'approved'[\s\S]*'rejected'[\s\S]*'recorded_by_authority'/)
    assert.match(sql012, /attendances_revision_no_chk[\s\S]*check\s*\(\s*revision_no\s*>=\s*1\s*\)/)
    assert.match(sql012, /attendances_recorded_by_fkey[\s\S]*foreign\s+key\s*\(\s*recorded_by\s*\)\s+references\s+accounts\s*\(\s*username\s*\)\s+on\s+delete\s+restrict/)
    assert.match(sql012, /attendances_reviewed_by_fkey[\s\S]*foreign\s+key\s*\(\s*reviewed_by\s*\)\s+references\s+accounts\s*\(\s*username\s*\)\s+on\s+delete\s+restrict/)
    assert.match(sql012, /attendances_review_reason_chk[\s\S]*review_reason\s+is\s+null\s+or\s+length\(trim\(review_reason\)\)\s*>\s*0/)
    assert.match(sql012, /attendances_source_reference_chk[\s\S]*source_reference\s+is\s+null\s+or\s+length\(trim\(source_reference\)\)\s*>\s*0/)
    assert.match(sql012, /attendances_device_id_chk[\s\S]*device_id\s+is\s+null\s+or\s+length\(trim\(device_id\)\)\s*>\s*0/)

    // Approvals nullable JSONB column
    assert.match(sql012, /alter\s+table\s+if\s+exists\s+approvals[\s\S]*add\s+column\s+if\s+not\s+exists\s+change_payload\s+jsonb/)

    // Exact 2 additive indexes
    assert.match(sql012, /create\s+index\s+if\s+not\s+exists\s+attendances_review_queue_idx[\s\S]*on\s+attendances\s*\(\s*company_id\s*,\s*work_date\s+desc\s*\)[\s\S]*where\s+review_status\s*=\s*'pending'/)
    assert.match(sql012, /create\s+index\s+if\s+not\s+exists\s+attendances_assignment_review_idx[\s\S]*on\s+attendances\s*\(\s*assignment_id\s*,\s*review_status\s*,\s*work_date\s+desc\s*\)/)
  })

  it('migration 014 (Gate 4.1B / OOD-4.1-2) idempoten, independen dari 013, tanpa CROSS JOIN, lengkap dengan provenance & anti-replay DDL', () => {
    const mig014Path = path.resolve(process.cwd(), 'db', '014_main_provenance_hardening.sql')
    assert.equal(fs.existsSync(mig014Path), true, 'db/014_main_provenance_hardening.sql harus tersedia')
    const raw014 = fs.readFileSync(mig014Path, 'utf8')
    const sql014 = raw014.replace(/--[^\n]*/g, '').toLowerCase()

    // Independen dari 013 & bebas CROSS JOIN
    assert.doesNotMatch(sql014, /\bcross\s+join\b/)
    assert.doesNotMatch(sql014, /\b013\b/)

    // Idempoten DDL account_companies provenance
    assert.match(sql014, /alter\s+table\s+if\s+exists\s+account_companies/)
    assert.match(sql014, /add\s+column\s+if\s+not\s+exists\s+provenance_status\s+text\s+not\s+null\s+default\s+'unverified_historical'/)
    assert.match(sql014, /add\s+column\s+if\s+not\s+exists\s+provenance_verified_by\s+text/)
    assert.match(sql014, /add\s+column\s+if\s+not\s+exists\s+provenance_verified_at\s+timestamptz/)
    assert.match(sql014, /do\s+\$\$[\s\S]*account_companies_provenance_status_chk[\s\S]*'verified_explicit'[\s\S]*'unverified_historical'[\s\S]*'auto_expanded'/)
    assert.match(sql014, /create\s+index\s+if\s+not\s+exists\s+account_companies_prov_idx\s+on\s+account_companies\s*\(\s*username\s*,\s*provenance_status\s*\)/)

    // Rekonsiliasi akun OOD-4.1-2 LOCKED (guarded terhadap FK ON DELETE RESTRICT)
    assert.match(sql014, /delete\s+from\s+account_companies[\s\S]*\('admin',\s*'user'\)[\s\S]*created_by\)\s*=\s*'system'/)
    assert.match(sql014, /delete\s+from\s+sessions[\s\S]*\('admin',\s*'user'\)[\s\S]*created_by\)\s*=\s*'system'/)
    assert.match(sql014, /delete\s+from\s+accounts[\s\S]*\('admin',\s*'user'\)[\s\S]*created_by\)\s*=\s*'system'/)
    assert.match(sql014, /approvals/)
    assert.match(sql014, /attendances/)
    assert.match(sql014, /set\s+provenance_status\s*=\s*'auto_expanded'[\s\S]*'dev'/)
    assert.match(sql014, /set\s+provenance_status\s*=\s*'verified_explicit'[\s\S]*provenance_verified_by\s*=\s*'owner_ood_4_1_2'[\s\S]*'penguji'[\s\S]*\('nkp',\s*'phl'\)[\s\S]*'user'/)

    // activity_logs.company_id default 'system' (tanpa mengubah baris historis) & user_2fa.last_used_totp_step
    assert.match(sql014, /alter\s+table\s+if\s+exists\s+activity_logs[\s\S]*add\s+column\s+if\s+not\s+exists\s+company_id\s+text\s+not\s+null\s+default\s+'system'/)
    assert.match(sql014, /alter\s+table\s+activity_logs[\s\S]*alter\s+column\s+company_id\s+set\s+default\s+'system'/)
    assert.doesNotMatch(sql014, /\bupdate\s+activity_logs\b/)
    assert.match(sql014, /alter\s+table\s+if\s+exists\s+user_2fa[\s\S]*add\s+column\s+if\s+not\s+exists\s+last_used_totp_step\s+bigint/)
  })

  it('migration 013 (Gate 4.1D Non-Live / OOD-3.2-3 Opsi B) memasang trigger append-only approvals secara idempoten, non-destruktif, & independen dari 014', () => {
    const mig013Path = path.resolve(process.cwd(), 'db', '013_approvals_append_only.sql')
    assert.equal(fs.existsSync(mig013Path), true, 'db/013_approvals_append_only.sql harus tersedia')
    const sql013 = fs.readFileSync(mig013Path, 'utf8').replace(/--[^\n]*/g, '').toLowerCase()

    assert.doesNotMatch(sql013, /\bdrop\s+table\b/)
    assert.doesNotMatch(sql013, /\bdrop\s+column\b/)
    assert.doesNotMatch(sql013, /\btruncate\b/)
    assert.doesNotMatch(sql013, /\bdelete\s+from\b/)
    assert.doesNotMatch(sql013, /\bcross\s+join\b/)
    assert.doesNotMatch(sql013, /\b014\b/)

    assert.match(sql013, /create\s+or\s+replace\s+function\s+prevent_approvals_mutation\s*\(\s*\)\s+returns\s+trigger/)
    assert.match(sql013, /\braise\s+exception\b/)
    assert.match(sql013, /to_regclass\(\s*'public\.approvals'\s*\)\s+is\s+not\s+null/)
    assert.match(sql013, /create\s+trigger\s+trg_approvals_no_update[\s\S]*before\s+update\s+on\s+approvals[\s\S]*execute\s+function\s+prevent_approvals_mutation\s*\(\s*\)/)
    assert.match(sql013, /create\s+trigger\s+trg_approvals_no_delete[\s\S]*before\s+delete\s+on\s+approvals[\s\S]*execute\s+function\s+prevent_approvals_mutation\s*\(\s*\)/)
  })

  it('MA-11 (Static RLS Guard): seluruh tabel pada db/*.sql mengaktifkan ENABLE ROW LEVEL SECURITY dan bebas CREATE POLICY permisif', () => {
    const dbDir = path.resolve(process.cwd(), 'db')
    const sqlFiles = fs.readdirSync(dbDir).filter((f) => f.endsWith('.sql')).sort()
    assert.ok(sqlFiles.length >= 13, `Harus ada >= 13 file migrasi SQL, ditemukan ${sqlFiles.length}`)

    const combined = sqlFiles
      .map((f) => fs.readFileSync(path.join(dbDir, f), 'utf8').replace(/--[^\n]*/g, '').toLowerCase())
      .join('\n')

    const tables = new Set()
    const tableRe = /create\s+table\s+if\s+not\s+exists\s+([a-z_][a-z0-9_]*)\b/g
    for (const m of combined.matchAll(tableRe)) {
      tables.add(m[1])
    }

    assert.ok(tables.size >= 20, `Harus mendeteksi >= 20 tabel di db/*.sql, ditemukan ${tables.size}`)
    for (const tbl of tables) {
      assert.match(
        combined,
        new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?${tbl}\\s+enable\\s+row\\s+level\\s+security`),
        `Tabel ${tbl} wajib mengaktifkan ENABLE ROW LEVEL SECURITY`
      )
    }
    assert.doesNotMatch(combined, /\bcreate\s+policy\b/, 'db/*.sql tidak boleh menambahkan policy permisif default')
  })
})
