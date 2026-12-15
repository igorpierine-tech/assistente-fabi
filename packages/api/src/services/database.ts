import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { v4 as uuidv4 } from "uuid";
import { databasePath, tenantDbPath } from "../config/persistence";
import { getCurrentTenant } from "./tenant-context";

const DB_PATH = databasePath();

const tenantDbs = new Map<string, Database.Database>();
let legacyDb: Database.Database;

function openTenantDb(slug: string): Database.Database {
  const cached = tenantDbs.get(slug);
  if (cached) return cached;
  const dbPath = tenantDbPath(slug);
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  initTables(db);
  tenantDbs.set(slug, db);
  return db;
}

export function getTenantDb(slug: string): Database.Database {
  return openTenantDb(slug);
}

export function getDb(): Database.Database {
  const ctx = getCurrentTenant();
  if (ctx) return openTenantDb(ctx.tenantSlug);
  if (!legacyDb) {
    mkdirSync(dirname(DB_PATH), { recursive: true });
    legacyDb = new Database(DB_PATH);
    legacyDb.pragma("journal_mode = WAL");
    legacyDb.pragma("foreign_keys = ON");
    initTables(legacyDb);
  }
  return legacyDb;
}

function initTables(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'outro',
      client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
      client_name TEXT,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      notes TEXT,
      google_event_id TEXT,
      status TEXT NOT NULL DEFAULT 'previsto',
      reminders TEXT DEFAULT '[1440,60]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_appointments_start ON appointments(start_time);
    CREATE INDEX IF NOT EXISTS idx_appointments_client ON appointments(client_id);
    CREATE INDEX IF NOT EXISTS idx_appointments_google ON appointments(google_event_id);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_name TEXT,
      user_email TEXT,
      title TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id);
    CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);

    CREATE TABLE IF NOT EXISTS booking_settings (
      user_id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL DEFAULT 'Agende sua sessão',
      intro TEXT,
      timezone TEXT NOT NULL DEFAULT 'America/Cuiaba',
      work_hours TEXT NOT NULL DEFAULT '{"1":[["09:00","18:00"]],"2":[["09:00","18:00"]],"3":[["09:00","18:00"]],"4":[["09:00","18:00"]],"5":[["09:00","18:00"]],"6":[],"0":[]}',
      buffer_minutes INTEGER NOT NULL DEFAULT 15,
      max_advance_days INTEGER NOT NULL DEFAULT 60,
      min_notice_hours INTEGER NOT NULL DEFAULT 6,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS booking_session_types (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      duration_minutes INTEGER NOT NULL,
      color TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE(user_id, slug)
    );

    CREATE TABLE IF NOT EXISTS booking_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_type_id TEXT,
      session_type_name TEXT NOT NULL,
      client_name TEXT NOT NULL,
      client_email TEXT NOT NULL,
      client_phone TEXT,
      client_notes TEXT,
      requested_start TEXT NOT NULL,
      requested_end TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      google_event_id TEXT,
      manage_token TEXT UNIQUE NOT NULL,
      responded_at TEXT,
      responded_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_booking_requests_user_status ON booking_requests(user_id, status, requested_start);
    CREATE INDEX IF NOT EXISTS idx_booking_types_user ON booking_session_types(user_id, active, sort_order);

    CREATE TABLE IF NOT EXISTS catalog_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      kind TEXT NOT NULL DEFAULT 'servico',
      price_cents INTEGER NOT NULL DEFAULT 0,
      duration_minutes INTEGER,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_catalog_user ON catalog_items(user_id, sort_order);

    CREATE TABLE IF NOT EXISTS receivables (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      catalog_item_id TEXT REFERENCES catalog_items(id) ON DELETE SET NULL,
      client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
      client_name TEXT NOT NULL,
      item_name TEXT NOT NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0,
      service_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      paid_at TEXT,
      payment_method TEXT,
      status TEXT NOT NULL DEFAULT 'pendente',
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_receivables_user_status ON receivables(user_id, status, due_date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_receivables_appointment
      ON receivables(appointment_id) WHERE appointment_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS sales (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
      client_name TEXT NOT NULL,
      client_document TEXT,
      client_email TEXT,
      client_phone TEXT,
      catalog_item_id TEXT REFERENCES catalog_items(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      amount_cents INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT,
      installments INTEGER NOT NULL DEFAULT 1,
      sale_date TEXT NOT NULL,
      notes TEXT,
      contract_generated_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_sales_user_date ON sales(user_id, sale_date DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      action TEXT NOT NULL,
      resource TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS privacy_consents (
      user_id TEXT NOT NULL,
      version TEXT NOT NULL,
      accepted_at TEXT NOT NULL DEFAULT (datetime('now')),
      revoked_at TEXT,
      PRIMARY KEY (user_id, version)
    );

    CREATE INDEX IF NOT EXISTS idx_audit_user_created ON audit_logs(user_id, created_at);

    CREATE TABLE IF NOT EXISTS service_definitions (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      family TEXT NOT NULL,
      schema_fields TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contract_template_versions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      service_code TEXT,
      version TEXT NOT NULL,
      name TEXT NOT NULL,
      content TEXT NOT NULL,
      schema_version TEXT NOT NULL DEFAULT '1.0',
      status TEXT NOT NULL DEFAULT 'draft',
      content_hash TEXT,
      author TEXT,
      reviewer TEXT,
      approved_by TEXT,
      published_at TEXT,
      changelog TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, type, service_code, version)
    );

    CREATE TABLE IF NOT EXISTS contracts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      contract_number TEXT NOT NULL,
      sale_id TEXT REFERENCES sales(id) ON DELETE SET NULL,
      service_code TEXT NOT NULL,
      client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
      current_revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, contract_number)
    );

    CREATE TABLE IF NOT EXISTS contract_revisions (
      id TEXT PRIMARY KEY,
      contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      revision_number INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      snapshot TEXT NOT NULL,
      base_version_id TEXT,
      module_version_id TEXT,
      policy_version_id TEXT,
      content_hash TEXT,
      issued_at TEXT,
      valid_until TEXT,
      superseded_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(contract_id, revision_number)
    );

    CREATE TABLE IF NOT EXISTS contract_artifacts (
      id TEXT PRIMARY KEY,
      revision_id TEXT NOT NULL REFERENCES contract_revisions(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      content BLOB,
      mime_type TEXT NOT NULL DEFAULT 'application/pdf',
      file_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contract_parties (
      id TEXT PRIMARY KEY,
      revision_id TEXT NOT NULL REFERENCES contract_revisions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      name TEXT NOT NULL,
      document TEXT,
      email TEXT,
      phone TEXT,
      address TEXT,
      representative_name TEXT,
      representative_role TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contract_audit (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      contract_id TEXT,
      revision_id TEXT,
      action TEXT NOT NULL,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_contracts_user ON contracts(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_contracts_number ON contracts(user_id, contract_number);
    CREATE INDEX IF NOT EXISTS idx_contract_revisions_contract ON contract_revisions(contract_id);
    CREATE INDEX IF NOT EXISTS idx_contract_artifacts_revision ON contract_artifacts(revision_id);
    CREATE INDEX IF NOT EXISTS idx_contract_audit_contract ON contract_audit(contract_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_template_versions_type ON contract_template_versions(user_id, type, status);

    CREATE TABLE IF NOT EXISTS tenant_config (
      user_id TEXT PRIMARY KEY,
      business_name TEXT NOT NULL DEFAULT 'Meu Negócio',
      owner_name TEXT NOT NULL DEFAULT '',
      profession TEXT NOT NULL DEFAULT '',
      tagline TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
      locale TEXT NOT NULL DEFAULT 'pt-BR',
      logo_url TEXT,
      primary_color TEXT NOT NULL DEFAULT '#1a2e18',
      secondary_color TEXT NOT NULL DEFAULT '#b8873a',
      accent_color TEXT NOT NULL DEFAULT '#d9b268',
      heading_font TEXT NOT NULL DEFAULT '''Instrument Serif'', serif',
      body_font TEXT NOT NULL DEFAULT '''Geist'', system-ui, sans-serif',
      custom_prompt TEXT,
      onboarding_completed INTEGER NOT NULL DEFAULT 0,
      razao_social TEXT,
      cnpj TEXT,
      inscricao_estadual TEXT,
      inscricao_municipal TEXT,
      endereco TEXT,
      cep TEXT,
      email_comercial TEXT,
      telefone_comercial TEXT,
      representante_qualificacao TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

  `);

  // Existing databases predate multi-tenancy. Legacy rows are deliberately
  // quarantined instead of being assigned to the first user who logs in.
  const ensureOwnerColumn = (table: "clients" | "appointments") => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "user_id")) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT NOT NULL DEFAULT '__legacy_unowned__'`);
    }
  };
  ensureOwnerColumn("clients");
  ensureOwnerColumn("appointments");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_clients_user_name ON clients(user_id, name);
    CREATE INDEX IF NOT EXISTS idx_appointments_user_start ON appointments(user_id, start_time);
    CREATE INDEX IF NOT EXISTS idx_appointments_user_google ON appointments(user_id, google_event_id);
  `);
  const configuredRetention = Number(process.env.AUDIT_RETENTION_DAYS || 365);
  const retentionDays = Number.isInteger(configuredRetention)
    ? Math.min(Math.max(configuredRetention, 30), 3650)
    : 365;
  db.prepare(`DELETE FROM audit_logs WHERE created_at < datetime('now', ?)`).run(`-${retentionDays} days`);

  // Remove stale FK on booking_requests.session_type_id that pointed at
  // booking_session_types — session types now come from catalog_items.
  migrateBookingRequestsFK(db);

  // Add recurrence columns to booking_requests
  (() => {
    const cols = db.prepare("PRAGMA table_info(booking_requests)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    const newCols: [string, string][] = [
      ["recurrence_mode", "TEXT"],           // 'daily' | 'weekly' | 'monthly' | null
      ["recurrence_count", "INTEGER"],       // how many total occurrences
      ["recurrence_group_id", "TEXT"],        // shared id linking recurring siblings
    ];
    for (const [col, type] of newCols) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE booking_requests ADD COLUMN ${col} ${type}`);
      }
    }
  })();

  // Consolidate all existing data into the shared workspace, if configured.
  migrateToWorkspace(db);

  // Contract-provider columns on tenant_config (must run before seed)
  (() => {
    const cols = db.prepare("PRAGMA table_info(tenant_config)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    const newCols: [string, string][] = [
      ["razao_social", "TEXT"],
      ["cnpj", "TEXT"],
      ["inscricao_estadual", "TEXT"],
      ["inscricao_municipal", "TEXT"],
      ["endereco", "TEXT"],
      ["cep", "TEXT"],
      ["email_comercial", "TEXT"],
      ["telefone_comercial", "TEXT"],
      ["representante_qualificacao", "TEXT"],
    ];
    for (const [col, type] of newCols) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE tenant_config ADD COLUMN ${col} ${type}`);
      }
    }
  })();

  // Structured empresa address columns on tenant_config
  (() => {
    const cols = db.prepare("PRAGMA table_info(tenant_config)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    const addrCols: [string, string][] = [
      ["endereco_logradouro", "TEXT"],
      ["endereco_numero", "TEXT"],
      ["endereco_complemento", "TEXT"],
      ["endereco_bairro", "TEXT"],
      ["endereco_uf", "TEXT"],
    ];
    for (const [col, type] of addrCols) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE tenant_config ADD COLUMN ${col} ${type}`);
      }
    }
  })();

  // Branding / white-label columns on tenant_config
  (() => {
    const cols = db.prepare("PRAGMA table_info(tenant_config)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    const brandingCols: [string, string][] = [
      ["logo_data", "BLOB"],
      ["logo_mime", "TEXT"],
      ["favicon_data", "BLOB"],
      ["favicon_mime", "TEXT"],
    ];
    for (const [col, type] of brandingCols) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE tenant_config ADD COLUMN ${col} ${type}`);
      }
    }
  })();

  // Migrate old default colors to the correct Raízes e Riquezas palette
  db.prepare(`UPDATE tenant_config SET primary_color = '#1a2e18', secondary_color = '#b8873a', accent_color = '#d9b268' WHERE primary_color IN ('#7c3aed', '#7C3AED') OR (secondary_color = '#c8a951' OR accent_color = '#6b8f5e' OR accent_color = '#2f4a2b')`).run();
  db.prepare(`UPDATE tenant_config SET heading_font = '''Instrument Serif'', serif' WHERE heading_font = '''Playfair Display'', serif'`).run();

  // NFS-e Nacional columns on tenant_config
  (() => {
    const cols = db.prepare("PRAGMA table_info(tenant_config)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    const nfseCols: [string, string][] = [
      ["nfse_certificado_base64", "TEXT"],
      ["nfse_certificado_senha", "TEXT"],
      ["nfse_ambiente", "TEXT DEFAULT 'homologacao'"],
      ["nfse_codigo_municipio", "TEXT"],
      ["nfse_codigo_tributacao_nacional", "TEXT"],
      ["nfse_aliquota_iss", "REAL"],
      ["nfse_item_lista_servico", "TEXT"],
      ["nfse_regime_especial", "INTEGER"],
      ["nfse_optante_simples", "INTEGER DEFAULT 1"],
    ];
    for (const [col, type] of nfseCols) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE tenant_config ADD COLUMN ${col} ${type}`);
      }
    }
  })();

  // NFS-e invoices table
  db.exec(`
    CREATE TABLE IF NOT EXISTS nfse_invoices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      sale_id TEXT REFERENCES sales(id) ON DELETE SET NULL,
      numero_nfse TEXT,
      chave_acesso TEXT,
      codigo_verificacao TEXT,
      status TEXT NOT NULL DEFAULT 'pendente',
      valor_servico_cents INTEGER NOT NULL,
      descricao_servico TEXT NOT NULL,
      tomador_nome TEXT NOT NULL,
      tomador_documento TEXT,
      tomador_email TEXT,
      dps_xml TEXT,
      nfse_xml TEXT,
      danfse_url TEXT,
      erro_mensagem TEXT,
      emitida_em TEXT,
      cancelada_em TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_nfse_user_status ON nfse_invoices(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_nfse_sale ON nfse_invoices(sale_id);
    CREATE INDEX IF NOT EXISTS idx_nfse_chave ON nfse_invoices(chave_acesso);
  `);

  // One-time seed: populate the first tenant with real business data.
  seedFirstTenant(db);

  // Seed contract service definitions and templates.
  seedServiceDefinitions(db);
}

function migrateBookingRequestsFK(db: Database.Database) {
  const cols = db.prepare(`PRAGMA table_info(booking_requests)`).all() as Array<{ name: string }>;
  if (cols.length === 0) return;
  const fks = db.prepare(`PRAGMA foreign_key_list(booking_requests)`).all() as Array<{ table: string }>;
  if (!fks.some((fk) => fk.table === "booking_session_types")) return;
  db.pragma("foreign_keys = OFF");
  db.transaction(() => {
    db.exec(`
      CREATE TABLE booking_requests_new (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        session_type_id TEXT,
        session_type_name TEXT NOT NULL,
        client_name TEXT NOT NULL,
        client_email TEXT NOT NULL,
        client_phone TEXT,
        client_notes TEXT,
        requested_start TEXT NOT NULL,
        requested_end TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        google_event_id TEXT,
        manage_token TEXT UNIQUE NOT NULL,
        responded_at TEXT,
        responded_reason TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO booking_requests_new SELECT * FROM booking_requests;
      DROP TABLE booking_requests;
      ALTER TABLE booking_requests_new RENAME TO booking_requests;
      CREATE INDEX IF NOT EXISTS idx_booking_requests_user_status ON booking_requests(user_id, status, requested_start);
    `);
  })();
  db.pragma("foreign_keys = ON");
}

/**
 * When WORKSPACE_ID env var is set, all rows across the app's tables get
 * moved to that single owner id. Runs on every startup and is idempotent
 * (rows already at the workspace id are skipped).
 *
 * This is how we let multiple Google logins share the same data: everyone
 * effectively acts as the same "workspace user".
 */
function migrateToWorkspace(db: Database.Database) {
  const workspaceId = process.env.WORKSPACE_ID?.trim();
  if (!workspaceId) return;

  // Only genuinely SHARED resources go into the workspace. Appointments and
  // booking_requests stay per-user because each Google account has its own
  // Google Calendar; conversations stay per-user because chats are personal.
  const simpleTables = [
    "clients",
    "catalog_items",
    "receivables",
    "sales",
  ];

  db.transaction(() => {
    for (const table of simpleTables) {
      try {
        db.prepare(`UPDATE ${table} SET user_id = ? WHERE user_id != ?`).run(
          workspaceId,
          workspaceId
        );
      } catch (err) {
        console.warn(`Migration skip on ${table}:`, (err as Error).message);
      }
    }

    // booking_settings: PRIMARY KEY on user_id — collapse to single row.
    try {
      const alreadyExists = db
        .prepare(`SELECT user_id FROM booking_settings WHERE user_id = ?`)
        .get(workspaceId);
      if (alreadyExists) {
        db.prepare(`DELETE FROM booking_settings WHERE user_id != ?`).run(workspaceId);
      } else {
        const first = db
          .prepare(
            `SELECT slug, title, intro, timezone, work_hours, buffer_minutes,
                    max_advance_days, min_notice_hours
             FROM booking_settings WHERE user_id != ? LIMIT 1`
          )
          .get(workspaceId) as
          | {
              slug: string;
              title: string;
              intro: string | null;
              timezone: string;
              work_hours: string;
              buffer_minutes: number;
              max_advance_days: number;
              min_notice_hours: number;
            }
          | undefined;
        if (first) {
          db.prepare(`DELETE FROM booking_settings WHERE user_id != ?`).run(workspaceId);
          db.prepare(
            `INSERT INTO booking_settings
              (user_id, slug, title, intro, timezone, work_hours,
               buffer_minutes, max_advance_days, min_notice_hours)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            workspaceId,
            first.slug,
            first.title,
            first.intro,
            first.timezone,
            first.work_hours,
            first.buffer_minutes,
            first.max_advance_days,
            first.min_notice_hours
          );
        }
      }
    } catch (err) {
      console.warn("booking_settings migration:", (err as Error).message);
    }

    // booking_session_types: UNIQUE(user_id, slug) — reuse workspace rows,
    // fold in any non-workspace rows whose slug isn't already taken.
    try {
      const existingSlugs = new Set(
        (
          db
            .prepare(`SELECT slug FROM booking_session_types WHERE user_id = ?`)
            .all(workspaceId) as Array<{ slug: string }>
        ).map((r) => r.slug)
      );
      const others = db
        .prepare(`SELECT id, slug FROM booking_session_types WHERE user_id != ?`)
        .all(workspaceId) as Array<{ id: string; slug: string }>;
      for (const row of others) {
        if (existingSlugs.has(row.slug)) {
          db.prepare(`DELETE FROM booking_session_types WHERE id = ?`).run(row.id);
        } else {
          db.prepare(
            `UPDATE booking_session_types SET user_id = ? WHERE id = ?`
          ).run(workspaceId, row.id);
          existingSlugs.add(row.slug);
        }
      }
    } catch (err) {
      console.warn("booking_session_types migration:", (err as Error).message);
    }
  })();

  // ZapSign columns on sales
  (() => {
    const cols = db.prepare("PRAGMA table_info(sales)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has("zapsign_doc_token")) {
      db.exec(`ALTER TABLE sales ADD COLUMN zapsign_doc_token TEXT`);
    }
    if (!names.has("zapsign_status")) {
      db.exec(`ALTER TABLE sales ADD COLUMN zapsign_status TEXT`);
    }
    if (!names.has("zapsign_sign_url")) {
      db.exec(`ALTER TABLE sales ADD COLUMN zapsign_sign_url TEXT`);
    }
    if (!names.has("descricao_permuta")) {
      db.exec(`ALTER TABLE sales ADD COLUMN descricao_permuta TEXT`);
    }
  })();

  // ZapSign columns on contracts
  (() => {
    const cols = db.prepare("PRAGMA table_info(contracts)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has("zapsign_doc_token")) {
      db.exec(`ALTER TABLE contracts ADD COLUMN zapsign_doc_token TEXT`);
    }
    if (!names.has("zapsign_status")) {
      db.exec(`ALTER TABLE contracts ADD COLUMN zapsign_status TEXT`);
    }
    if (!names.has("zapsign_sign_url")) {
      db.exec(`ALTER TABLE contracts ADD COLUMN zapsign_sign_url TEXT`);
    }
  })();

  // Contract-related columns on clients
  (() => {
    const cols = db.prepare("PRAGMA table_info(clients)").all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has("document")) {
      db.exec(`ALTER TABLE clients ADD COLUMN document TEXT`);
    }
    if (!names.has("tipo_pessoa")) {
      db.exec(`ALTER TABLE clients ADD COLUMN tipo_pessoa TEXT DEFAULT 'PF'`);
    }
    if (!names.has("address")) {
      db.exec(`ALTER TABLE clients ADD COLUMN address TEXT`);
    }
    if (!names.has("inscricao_estadual")) {
      db.exec(`ALTER TABLE clients ADD COLUMN inscricao_estadual TEXT`);
    }
    const addrCols: [string, string][] = [
      ["endereco_logradouro", "TEXT"],
      ["endereco_numero", "TEXT"],
      ["endereco_complemento", "TEXT"],
      ["endereco_bairro", "TEXT"],
      ["endereco_cidade", "TEXT"],
      ["endereco_uf", "TEXT"],
      ["endereco_cep", "TEXT"],
      ["endereco_codigo_municipio", "TEXT"],
    ];
    for (const [col, type] of addrCols) {
      if (!names.has(col)) {
        db.exec(`ALTER TABLE clients ADD COLUMN ${col} ${type}`);
      }
    }
  })();

  try {
    db.exec(`ALTER TABLE receivables ADD COLUMN sale_id TEXT REFERENCES sales(id) ON DELETE CASCADE`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_receivables_sale ON receivables(sale_id) WHERE sale_id IS NOT NULL`);
    db.exec(`ALTER TABLE receivables ADD COLUMN installment_number INTEGER`);
    db.exec(`ALTER TABLE receivables ADD COLUMN total_installments INTEGER`);
  } catch { /* columns already exist */ }

}

function seedFirstTenant(db: Database.Database) {
  const updated = db.prepare(`
    UPDATE tenant_config
    SET business_name = COALESCE(business_name, 'Minha Empresa'),
        tagline = COALESCE(tagline, 'Agenda, clientes e assistente inteligente'),
        timezone = COALESCE(timezone, 'America/Sao_Paulo'),
        primary_color = COALESCE(primary_color, '#1a2e18'),
        secondary_color = COALESCE(secondary_color, '#b8873a'),
        accent_color = COALESCE(accent_color, '#d9b268'),
        updated_at = datetime('now')
    WHERE business_name IS NULL
  `).run();
  if (updated.changes > 0) {
    console.log(`[seed] Tenant config defaults applied for ${updated.changes} row(s)`);
  }
}

function seedServiceDefinitions(db: Database.Database) {
  const services = [
    { code: "perfil_comportamental", name: "Análise de Perfil Comportamental", family: "Perfil e desenvolvimento individual", fields: ["instrumento","versao_instrumento","responsavel_aplicacao","formato_devolutiva","quantidade_aplicacoes","destinatarios_relatorio","finalidade_aplicacao"] },
    { code: "coaching_pessoal", name: "Coaching Pessoal", family: "Perfil e desenvolvimento individual", fields: ["objetivos_iniciais","canal_suporte","horario_suporte","prazo_resposta_horas","materiais_inclusos"] },
    { code: "constelacao_empresarial", name: "Constelação Empresarial", family: "Práticas reflexivas", fields: ["tema","formato_dinamica","publico","limite_participantes","responsavel_facilitacao","entrega_sintese"] },
    { code: "constelacao_familiar", name: "Constelação Familiar", family: "Práticas reflexivas", fields: ["formato_dinamica","individual_ou_grupo","limite_participantes","responsavel_facilitacao"] },
    { code: "equipes_diagnostico_inicial", name: "Desenvolvimento de Equipes – 1º Diagnóstico", family: "Diagnósticos organizacionais", fields: ["equipe","areas_envolvidas","metodos_coleta","amostra_prevista","periodo_observado","criterio_agregacao","formato_devolutiva"] },
    { code: "empresa_diagnostico_inicial", name: "Diagnóstico Empresarial – 1º Diagnóstico", family: "Diagnósticos organizacionais", fields: ["areas_avaliadas","periodo_analise","documentos_requeridos","entrevistas_previstas","visitas_previstas","formato_relatorio"] },
    { code: "diagnostico_financeiro", name: "Diagnóstico Financeiro", family: "Diagnóstico financeiro", fields: ["pessoa_ou_empresa","periodo_analise","indicadores_escopo","fontes_documentais","premissas_cenarios","formato_relatorio"] },
    { code: "mentoria_individual_12", name: "Mentoria Individual", family: "Mentorias", fields: ["duracao_meses","foro"] },
    { code: "mentoria_grupo", name: "Mentoria em Grupo", family: "Mentorias", fields: ["turma","temas","minimo_participantes","maximo_participantes","data_limite_formacao","politica_turma_nao_formada","alternativa_ausencia","gravacao_prevista","prazo_acesso_materiais_dias"] },
    { code: "palestra_motivacional", name: "Palestra Motivacional", family: "Eventos e formação", fields: ["tema","palestrante","publico_alvo","publico_estimado","infraestrutura_contratante","infraestrutura_contratada","deslocamento","hospedagem","transmissao_prevista","licenca_conteudo"] },
    { code: "workshop_lideranca", name: "Workshop de Liderança", family: "Eventos e formação", fields: ["temas","programa","carga_horaria_minutos","limite_participantes","infraestrutura","materiais","certificado_incluso","presenca_minima_percentual"] },
    { code: "mentoria_adesao", name: "Mentoria – Contrato Áurea", family: "Mentorias", fields: ["nome_programa","duracao_meses","encontros_ao_vivo","sessao_individual","comunidade","agente_ia","email_contato","foro"] },
    { code: "consultoria_financeira", name: "Consultoria Financeira", family: "Consultoria", fields: ["duracao_meses","email_contato","foro"] },
  ];

  const insert = db.prepare(
    `INSERT OR IGNORE INTO service_definitions (code, name, family, schema_fields) VALUES (?, ?, ?, ?)`
  );
  for (const s of services) {
    insert.run(s.code, s.name, s.family, JSON.stringify(s.fields));
  }

  db.prepare(`UPDATE service_definitions SET name = ? WHERE code = ? AND name != ?`)
    .run("Mentoria – Contrato Áurea", "mentoria_adesao", "Mentoria – Contrato Áurea");

  db.prepare(`UPDATE service_definitions SET name = ?, schema_fields = ? WHERE code = ?`)
    .run("Mentoria Individual", JSON.stringify(["duracao_meses","foro"]), "mentoria_individual_12");
}

// --- Clients ---

export interface ClientRow {
  id: string;
  user_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  document: string | null;
  tipo_pessoa: string | null;
  address: string | null;
  inscricao_estadual: string | null;
  endereco_logradouro: string | null;
  endereco_numero: string | null;
  endereco_complemento: string | null;
  endereco_bairro: string | null;
  endereco_cidade: string | null;
  endereco_uf: string | null;
  endereco_cep: string | null;
  endereco_codigo_municipio: string | null;
  created_at: string;
  updated_at: string;
}

export function listClients(userId: string | null, search?: string): ClientRow[] {
  const d = getDb();
  if (userId === null) {
    if (search) {
      return d.prepare(
        `SELECT * FROM clients WHERE name LIKE ? OR phone LIKE ? OR email LIKE ? ORDER BY name`
      ).all(`%${search}%`, `%${search}%`, `%${search}%`) as ClientRow[];
    }
    return d.prepare(`SELECT * FROM clients ORDER BY name`).all() as ClientRow[];
  }
  if (search) {
    return d.prepare(
      `SELECT * FROM clients WHERE user_id = ? AND (name LIKE ? OR phone LIKE ? OR email LIKE ?) ORDER BY name`
    ).all(userId, `%${search}%`, `%${search}%`, `%${search}%`) as ClientRow[];
  }
  return d.prepare(`SELECT * FROM clients WHERE user_id = ? ORDER BY name`).all(userId) as ClientRow[];
}

export function getClient(userId: string | null, id: string): ClientRow | undefined {
  if (userId === null) {
    return getDb().prepare(`SELECT * FROM clients WHERE id = ?`).get(id) as ClientRow | undefined;
  }
  return getDb().prepare(`SELECT * FROM clients WHERE user_id = ? AND id = ?`).get(userId, id) as ClientRow | undefined;
}

export function getClientByName(userId: string | null, name: string): ClientRow | undefined {
  if (userId === null) {
    return getDb().prepare(`SELECT * FROM clients WHERE LOWER(name) = LOWER(?)`).get(name) as ClientRow | undefined;
  }
  return getDb().prepare(`SELECT * FROM clients WHERE user_id = ? AND LOWER(name) = LOWER(?)`).get(userId, name) as ClientRow | undefined;
}

export function createClient(userId: string, data: { name: string; phone?: string; email?: string; notes?: string; document?: string; tipo_pessoa?: string; address?: string; inscricao_estadual?: string; endereco_logradouro?: string; endereco_numero?: string; endereco_complemento?: string; endereco_bairro?: string; endereco_cidade?: string; endereco_uf?: string; endereco_cep?: string; endereco_codigo_municipio?: string }): ClientRow {
  const id = uuidv4();
  getDb().prepare(
    `INSERT INTO clients (id, user_id, name, phone, email, notes, document, tipo_pessoa, address, inscricao_estadual, endereco_logradouro, endereco_numero, endereco_complemento, endereco_bairro, endereco_cidade, endereco_uf, endereco_cep, endereco_codigo_municipio) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, userId, data.name, data.phone || null, data.email || null, data.notes || null, data.document || null, data.tipo_pessoa || "PF", data.address || null, data.inscricao_estadual || null, data.endereco_logradouro || null, data.endereco_numero || null, data.endereco_complemento || null, data.endereco_bairro || null, data.endereco_cidade || null, data.endereco_uf || null, data.endereco_cep || null, data.endereco_codigo_municipio || null);
  return getClient(userId, id)!;
}

export function updateClient(userId: string, id: string, data: Partial<{ name: string; phone: string; email: string; notes: string; document: string; tipo_pessoa: string; address: string; inscricao_estadual: string; endereco_logradouro: string; endereco_numero: string; endereco_complemento: string; endereco_bairro: string; endereco_cidade: string; endereco_uf: string; endereco_cep: string; endereco_codigo_municipio: string }>): ClientRow | undefined {
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (val !== undefined) {
      fields.push(`${key} = ?`);
      values.push(val);
    }
  }
  if (fields.length === 0) return getClient(userId, id);
  fields.push(`updated_at = datetime('now')`);
  values.push(userId, id);
  getDb().prepare(`UPDATE clients SET ${fields.join(", ")} WHERE user_id = ? AND id = ?`).run(...values);
  return getClient(userId, id);
}

export function deleteClient(userId: string, id: string): boolean {
  const result = getDb().prepare(`DELETE FROM clients WHERE user_id = ? AND id = ?`).run(userId, id);
  return result.changes > 0;
}

// --- Appointments ---

export interface AppointmentRow {
  id: string;
  user_id: string;
  title: string;
  type: string;
  client_id: string | null;
  client_name: string | null;
  start_time: string;
  end_time: string;
  notes: string | null;
  google_event_id: string | null;
  status: string;
  reminders: string;
  created_at: string;
  updated_at: string;
}

/**
 * Owner ids to match when READING appointments/booking_requests. Includes
 * both the personal user id and the legacy shared workspace id, so
 * appointments created before the per-user split remain visible.
 * WRITE operations still use only the personal id — we never change the
 * owner of legacy rows.
 */
function appointmentOwnerIds(personalUserId: string | null): string[] | null {
  if (personalUserId === null) return null;
  const workspaceId = process.env.WORKSPACE_ID?.trim();
  if (workspaceId && workspaceId !== personalUserId) {
    return [personalUserId, workspaceId];
  }
  return [personalUserId];
}

export function listAppointments(userId: string | null, filters?: { startDate?: string; endDate?: string; clientId?: string; status?: string }): AppointmentRow[] {
  const ids = appointmentOwnerIds(userId);
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (ids) {
    const placeholders = ids.map(() => "?").join(", ");
    conditions.push(`user_id IN (${placeholders})`);
    params.push(...ids);
  }

  if (filters?.startDate) {
    conditions.push(`start_time >= ?`);
    params.push(filters.startDate);
  }
  if (filters?.endDate) {
    conditions.push(`start_time <= ?`);
    params.push(filters.endDate);
  }
  if (filters?.clientId) {
    conditions.push(`client_id = ?`);
    params.push(filters.clientId);
  }
  if (filters?.status) {
    conditions.push(`status = ?`);
    params.push(filters.status);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  return getDb().prepare(`SELECT * FROM appointments ${where} ORDER BY start_time`).all(...params) as AppointmentRow[];
}

export function getAppointment(userId: string | null, id: string): AppointmentRow | undefined {
  if (userId === null) {
    return getDb().prepare(`SELECT * FROM appointments WHERE id = ?`).get(id) as AppointmentRow | undefined;
  }
  const ids = appointmentOwnerIds(userId)!;
  const placeholders = ids.map(() => "?").join(", ");
  return getDb()
    .prepare(`SELECT * FROM appointments WHERE user_id IN (${placeholders}) AND id = ?`)
    .get(...ids, id) as AppointmentRow | undefined;
}

export function getAppointmentByGoogleId(userId: string, googleEventId: string): AppointmentRow | undefined {
  const ids = appointmentOwnerIds(userId);
  const placeholders = ids.map(() => "?").join(", ");
  return getDb()
    .prepare(
      `SELECT * FROM appointments WHERE user_id IN (${placeholders}) AND google_event_id = ?`
    )
    .get(...ids, googleEventId) as AppointmentRow | undefined;
}

export function createAppointment(userId: string, data: {
  title: string;
  type?: string;
  clientId?: string;
  clientName?: string;
  startTime: string;
  endTime: string;
  notes?: string;
  googleEventId?: string;
  status?: string;
}): AppointmentRow {
  const id = uuidv4();
  getDb().prepare(
    `INSERT INTO appointments (id, user_id, title, type, client_id, client_name, start_time, end_time, notes, google_event_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    userId,
    data.title,
    data.type || "outro",
    data.clientId || null,
    data.clientName || null,
    data.startTime,
    data.endTime,
    data.notes || null,
    data.googleEventId || null,
    data.status || "previsto"
  );
  return getAppointment(userId, id)!;
}

export function updateAppointment(userId: string | null, id: string, data: Partial<{
  title: string;
  type: string;
  clientId: string;
  clientName: string;
  startTime: string;
  endTime: string;
  notes: string;
  googleEventId: string;
  status: string;
}>): AppointmentRow | undefined {
  const fieldMap: Record<string, string> = {
    clientId: "client_id",
    clientName: "client_name",
    startTime: "start_time",
    endTime: "end_time",
    googleEventId: "google_event_id",
  };

  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (val !== undefined) {
      const col = fieldMap[key] || key;
      fields.push(`${col} = ?`);
      values.push(val);
    }
  }
  if (fields.length === 0) return getAppointment(userId, id);
  fields.push(`updated_at = datetime('now')`);
  const ids = appointmentOwnerIds(userId);
  if (ids) {
    const placeholders = ids.map(() => "?").join(", ");
    values.push(...ids, id);
    getDb()
      .prepare(
        `UPDATE appointments SET ${fields.join(", ")} WHERE user_id IN (${placeholders}) AND id = ?`
      )
      .run(...values);
  } else {
    values.push(id);
    getDb()
      .prepare(`UPDATE appointments SET ${fields.join(", ")} WHERE id = ?`)
      .run(...values);
  }
  return getAppointment(userId, id);
}

export function deleteAppointment(userId: string | null, id: string): boolean {
  const ids = appointmentOwnerIds(userId);
  if (ids) {
    const placeholders = ids.map(() => "?").join(", ");
    const result = getDb()
      .prepare(`DELETE FROM appointments WHERE user_id IN (${placeholders}) AND id = ?`)
      .run(...ids, id);
    return result.changes > 0;
  }
  const result = getDb().prepare(`DELETE FROM appointments WHERE id = ?`).run(id);
  return result.changes > 0;
}

export function getClientAppointments(userId: string | null, clientId: string): AppointmentRow[] {
  if (userId === null) {
    return getDb()
      .prepare(`SELECT * FROM appointments WHERE client_id = ? ORDER BY start_time DESC`)
      .all(clientId) as AppointmentRow[];
  }
  const ids = appointmentOwnerIds(userId)!;
  const placeholders = ids.map(() => "?").join(", ");
  return getDb()
    .prepare(
      `SELECT * FROM appointments WHERE user_id IN (${placeholders}) AND client_id = ? ORDER BY start_time DESC`
    )
    .all(...ids, clientId) as AppointmentRow[];
}

// --- Conversations ---

export interface ConversationRow {
  id: string;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: number;
  conversation_id: string;
  role: string;
  content: string;
  created_at: string;
}

export function listConversations(userId: string | null, limit = 50): ConversationRow[] {
  if (userId === null) {
    return getDb().prepare(
      `SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?`
    ).all(limit) as ConversationRow[];
  }
  return getDb().prepare(
    `SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`
  ).all(userId, limit) as ConversationRow[];
}

export function getConversation(userId: string | null, id: string): ConversationRow | undefined {
  if (userId === null) {
    return getDb().prepare(`SELECT * FROM conversations WHERE id = ?`).get(id) as ConversationRow | undefined;
  }
  return getDb().prepare(`SELECT * FROM conversations WHERE user_id = ? AND id = ?`).get(userId, id) as ConversationRow | undefined;
}

export function createConversation(data: {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  title?: string;
}): ConversationRow {
  getDb().prepare(
    `INSERT INTO conversations (id, user_id, user_name, user_email, title) VALUES (?, ?, ?, ?, ?)`
  ).run(data.id, data.userId, data.userName || null, data.userEmail || null, data.title || null);
  return getConversation(data.userId, data.id)!;
}

export function updateConversationTitle(userId: string, id: string, title: string): void {
  getDb().prepare(
    `UPDATE conversations SET title = ?, updated_at = datetime('now') WHERE user_id = ? AND id = ?`
  ).run(title, userId, id);
}

export function touchConversation(userId: string, id: string): void {
  getDb().prepare(
    `UPDATE conversations SET updated_at = datetime('now') WHERE user_id = ? AND id = ?`
  ).run(userId, id);
}

export function deleteConversation(userId: string, id: string): boolean {
  const result = getDb().prepare(`DELETE FROM conversations WHERE user_id = ? AND id = ?`).run(userId, id);
  return result.changes > 0;
}

export function getMessages(userId: string | null, conversationId: string): MessageRow[] {
  if (userId === null) {
    return getDb().prepare(
      `SELECT messages.* FROM messages
       WHERE messages.conversation_id = ?
       ORDER BY messages.created_at ASC`
    ).all(conversationId) as MessageRow[];
  }
  return getDb().prepare(
    `SELECT messages.* FROM messages
     INNER JOIN conversations ON conversations.id = messages.conversation_id
     WHERE conversations.user_id = ? AND messages.conversation_id = ?
     ORDER BY messages.created_at ASC`
  ).all(userId, conversationId) as MessageRow[];
}

export function addMessage(userId: string, conversationId: string, role: string, content: string): MessageRow {
  const result = getDb().prepare(
    `INSERT INTO messages (conversation_id, role, content)
     SELECT id, ?, ? FROM conversations WHERE user_id = ? AND id = ?`
  ).run(role, content, userId, conversationId);
  if (result.changes !== 1) throw new Error("Conversa não encontrada");
  touchConversation(userId, conversationId);
  return getDb().prepare(`SELECT * FROM messages WHERE id = ?`).get(result.lastInsertRowid) as MessageRow;
}

export function generateTitle(firstMessage: string): string {
  const clean = firstMessage.replace(/\n/g, " ").trim();
  if (clean.length <= 60) return clean;
  return clean.substring(0, 57) + "...";
}

// --- Audit and privacy ---

export function writeAuditLog(userId: string | null, action: string, resource: string, statusCode: number): void {
  getDb().prepare(
    `INSERT INTO audit_logs (user_id, action, resource, status_code) VALUES (?, ?, ?, ?)`
  ).run(userId, action, resource, statusCode);
}

export function recordPrivacyConsent(userId: string, version: string): void {
  getDb().prepare(`
    INSERT INTO privacy_consents (user_id, version, accepted_at, revoked_at)
    VALUES (?, ?, datetime('now'), NULL)
    ON CONFLICT(user_id, version) DO UPDATE SET accepted_at = datetime('now'), revoked_at = NULL
  `).run(userId, version);
}

export function getPrivacyConsent(userId: string, version: string): { accepted_at: string; revoked_at: string | null } | undefined {
  return getDb().prepare(
    `SELECT accepted_at, revoked_at FROM privacy_consents WHERE user_id = ? AND version = ?`
  ).get(userId, version) as { accepted_at: string; revoked_at: string | null } | undefined;
}

export function exportUserData(userId: string) {
  const database = getDb();
  const clients = database.prepare(`SELECT * FROM clients WHERE user_id = ?`).all(userId);
  const appointments = database.prepare(`SELECT * FROM appointments WHERE user_id = ?`).all(userId);
  const conversations = database.prepare(`SELECT * FROM conversations WHERE user_id = ?`).all(userId) as ConversationRow[];
  const messages = database.prepare(`
    SELECT messages.* FROM messages
    INNER JOIN conversations ON conversations.id = messages.conversation_id
    WHERE conversations.user_id = ? ORDER BY messages.created_at
  `).all(userId);
  const consents = database.prepare(`SELECT version, accepted_at, revoked_at FROM privacy_consents WHERE user_id = ?`).all(userId);
  const bookingSettings = database.prepare(`SELECT * FROM booking_settings WHERE user_id = ?`).get(userId) || null;
  const bookingSessionTypes = database.prepare(`SELECT * FROM booking_session_types WHERE user_id = ?`).all(userId);
  const bookingRequests = database.prepare(`SELECT * FROM booking_requests WHERE user_id = ?`).all(userId);
  const sales = database.prepare(`SELECT * FROM sales WHERE user_id = ?`).all(userId);
  const receivables = database.prepare(`SELECT * FROM receivables WHERE user_id = ?`).all(userId);
  const catalogItems = database.prepare(`SELECT * FROM catalog_items WHERE user_id = ?`).all(userId);
  const contracts = database.prepare(`SELECT * FROM contracts WHERE user_id = ?`).all(userId);
  const contractRevisions = database.prepare(`
    SELECT cr.* FROM contract_revisions cr
    INNER JOIN contracts c ON c.id = cr.contract_id
    WHERE c.user_id = ?
  `).all(userId);
  const contractParties = database.prepare(`
    SELECT cp.* FROM contract_parties cp
    INNER JOIN contracts c ON c.id = cp.contract_id
    WHERE c.user_id = ?
  `).all(userId);
  const nfseInvoices = database.prepare(`SELECT * FROM nfse_invoices WHERE user_id = ?`).all(userId);
  const serviceDefinitions = database.prepare(`SELECT * FROM service_definitions WHERE user_id = ?`).all(userId);
  const contractArtifacts = database.prepare(`
    SELECT ca.* FROM contract_artifacts ca
    INNER JOIN contracts c ON c.id = ca.contract_id
    WHERE c.user_id = ?
  `).all(userId);
  const contractTemplateVersions = database.prepare(`SELECT * FROM contract_template_versions WHERE user_id = ?`).all(userId);
  const googleTokens = database.prepare(`SELECT user_id, email, token_type, expires_at, scope, created_at, updated_at FROM google_tokens WHERE user_id = ?`).all(userId);
  const tenantConfig = database.prepare(`
    SELECT user_id, business_name, owner_name, profession, tagline, timezone, locale,
           razao_social, cnpj, inscricao_estadual, inscricao_municipal,
           endereco, endereco_logradouro, endereco_numero, endereco_complemento,
           endereco_bairro, endereco_uf, cep, email_comercial, telefone_comercial,
           representante_qualificacao, created_at, updated_at
    FROM tenant_config WHERE user_id = ?
  `).get(userId) || null;
  const audit = database.prepare(`
    SELECT action, resource, status_code, created_at FROM audit_logs
    WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000
  `).all(userId);
  return {
    clients, appointments, conversations, messages,
    bookingSettings, bookingSessionTypes, bookingRequests,
    sales, receivables, catalogItems,
    contracts, contractRevisions, contractParties, contractArtifacts,
    contractTemplateVersions,
    nfseInvoices, serviceDefinitions, googleTokens,
    tenantConfig, consents, audit,
  };
}

export function deleteUserData(userId: string): void {
  const database = getDb();
  database.transaction(() => {
    database.prepare(`DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)`).run(userId);
    database.prepare(`DELETE FROM conversations WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM contract_audit WHERE contract_id IN (SELECT id FROM contracts WHERE user_id = ?)`).run(userId);
    database.prepare(`DELETE FROM contract_artifacts WHERE contract_id IN (SELECT id FROM contracts WHERE user_id = ?)`).run(userId);
    database.prepare(`DELETE FROM contract_parties WHERE contract_id IN (SELECT id FROM contracts WHERE user_id = ?)`).run(userId);
    database.prepare(`DELETE FROM contract_revisions WHERE contract_id IN (SELECT id FROM contracts WHERE user_id = ?)`).run(userId);
    database.prepare(`DELETE FROM contracts WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM contract_template_versions WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM nfse_invoices WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM receivables WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM sales WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM catalog_items WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM service_definitions WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM appointments WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM clients WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM booking_requests WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM booking_session_types WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM booking_settings WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM privacy_consents WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM google_tokens WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM audit_logs WHERE user_id = ?`).run(userId);
    database.prepare(`DELETE FROM tenant_config WHERE user_id = ?`).run(userId);
  })();
}

// --- Tenant Config ---

export interface TenantConfigRow {
  user_id: string;
  business_name: string;
  owner_name: string;
  profession: string;
  tagline: string;
  timezone: string;
  locale: string;
  logo_url: string | null;
  primary_color: string;
  secondary_color: string;
  accent_color: string;
  heading_font: string;
  body_font: string;
  custom_prompt: string | null;
  onboarding_completed: number;
  razao_social: string | null;
  cnpj: string | null;
  inscricao_estadual: string | null;
  inscricao_municipal: string | null;
  endereco: string | null;
  endereco_logradouro: string | null;
  endereco_numero: string | null;
  endereco_complemento: string | null;
  endereco_bairro: string | null;
  endereco_uf: string | null;
  cep: string | null;
  email_comercial: string | null;
  telefone_comercial: string | null;
  representante_qualificacao: string | null;
  logo_data: Buffer | null;
  logo_mime: string | null;
  favicon_data: Buffer | null;
  favicon_mime: string | null;
  nfse_certificado_base64: string | null;
  nfse_certificado_senha: string | null;
  nfse_ambiente: string | null;
  nfse_codigo_municipio: string | null;
  nfse_codigo_tributacao_nacional: string | null;
  nfse_aliquota_iss: number | null;
  nfse_item_lista_servico: string | null;
  nfse_regime_especial: number | null;
  nfse_optante_simples: number | null;
  created_at: string;
  updated_at: string;
}

export function getTenantConfig(userId: string): TenantConfigRow | undefined {
  return getDb().prepare(`SELECT * FROM tenant_config WHERE user_id = ?`).get(userId) as TenantConfigRow | undefined;
}

export function upsertTenantConfig(userId: string, config: Partial<Omit<TenantConfigRow, "user_id" | "created_at" | "updated_at">>): TenantConfigRow {
  const database = getDb();
  const existing = getTenantConfig(userId);

  if (existing) {
    const fields: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(config)) {
      if (value !== undefined) {
        fields.push(`${key} = ?`);
        values.push(value);
      }
    }
    if (fields.length > 0) {
      fields.push(`updated_at = datetime('now')`);
      values.push(userId);
      database.prepare(`UPDATE tenant_config SET ${fields.join(", ")} WHERE user_id = ?`).run(...values);
    }
  } else {
    const keys = ["user_id"];
    const placeholders = ["?"];
    const values: unknown[] = [userId];
    for (const [key, value] of Object.entries(config)) {
      if (value !== undefined) {
        keys.push(key);
        placeholders.push("?");
        values.push(value);
      }
    }
    database.prepare(`INSERT INTO tenant_config (${keys.join(", ")}) VALUES (${placeholders.join(", ")})`).run(...values);
  }

  return getTenantConfig(userId)!;
}
