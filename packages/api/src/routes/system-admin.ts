import { Router, type Router as ExpressRouter } from "express";
import {
  listTenants,
  getTenantById,
  getTenantBySlug,
  createTenant,
  updateTenant,
  deleteTenant,
  listMasterUsers,
  getMasterUserByEmail,
  getMasterUserById,
  createMasterUser,
  updateMasterUser,
  getUserTenants,
  addUserToTenant,
  removeUserFromTenant,
  setUserTenantProfile,
  listAccessProfiles,
  getAccessProfileById,
  createAccessProfile,
  updateAccessProfile,
  deleteAccessProfile,
  getUserModules,
  SYSTEM_MODULES,
  listPlans,
  getPlanById,
  getPlanBySlug,
  createPlan,
  updatePlan,
  listSubscriptions,
  getSubscriptionByTenant,
  createSubscription,
  updateSubscription,
  getMasterDb,
} from "../services/master-db";
import { hashPassword, updatePassword, getUserByEmail } from "../services/users-db";
import { getTenantDb, upsertTenantConfig } from "../services/database";
import { tenantContext } from "../services/tenant-context";
import { requireUser, requirePlatformRole } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import {
  createTenantSchema, updateTenantSchema,
  createTenantUserSchema, updateTenantUserSchema,
  createProfileSchema, updateProfileSchema,
  createPlanSchema, updatePlanSchema,
  createSubscriptionSchema, updateSubscriptionSchema,
  setPasswordSchema,
} from "../schemas";
import "../session-types";

const router: ExpressRouter = Router();

// Accessible to any authenticated user (before super_admin guard)
router.get("/my-modules", requireUser, (req, res) => {
  const appUser = req.session.appUser;
  if (!appUser?.tenantId) {
    res.json(SYSTEM_MODULES.map(m => m.id));
    return;
  }
  res.json(getUserModules(appUser.id, appUser.tenantId));
});

// Everything below requires super_admin
router.use(requireUser, requirePlatformRole("super_admin"));

// --- Modules ---

router.get("/modules", (_req, res) => {
  res.json(SYSTEM_MODULES);
});

// --- Access Profiles ---

router.get("/profiles", (req, res) => {
  const tenantId = req.session.appUser!.tenantId;
  if (!tenantId) {
    res.status(400).json({ error: "Nenhuma empresa selecionada" });
    return;
  }
  const profiles = listAccessProfiles(tenantId);
  res.json(profiles.map(p => ({
    ...p,
    modules: JSON.parse(p.modules),
  })));
});

router.post("/profiles", validateBody(createProfileSchema), (req, res) => {
  const tenantId = req.session.appUser!.tenantId;
  if (!tenantId) {
    res.status(400).json({ error: "Nenhuma empresa selecionada" });
    return;
  }
  const { name, modules } = req.body;
  const validModules = modules.filter((m: string) => SYSTEM_MODULES.some(sm => sm.id === m));
  const profile = createAccessProfile({ tenantId, name, modules: validModules });
  res.status(201).json({ ...profile, modules: JSON.parse(profile.modules) });
});

router.put("/profiles/:id", validateBody(updateProfileSchema), (req, res) => {
  const profile = getAccessProfileById(req.params.id);
  if (!profile) {
    res.status(404).json({ error: "Perfil não encontrado" });
    return;
  }
  const tenantId = req.session.appUser!.tenantId;
  if (profile.tenant_id !== tenantId) {
    res.status(403).json({ error: "Sem permissão" });
    return;
  }
  const { name, modules } = req.body;
  const validModules = Array.isArray(modules)
    ? modules.filter((m: string) => SYSTEM_MODULES.some(sm => sm.id === m))
    : undefined;
  const updated = updateAccessProfile(req.params.id, { name, modules: validModules });
  if (updated) {
    res.json({ ...updated, modules: JSON.parse(updated.modules) });
  } else {
    res.status(404).json({ error: "Perfil não encontrado" });
  }
});

router.delete("/profiles/:id", (req, res) => {
  const profile = getAccessProfileById(req.params.id);
  if (!profile) {
    res.status(404).json({ error: "Perfil não encontrado" });
    return;
  }
  const tenantId = req.session.appUser!.tenantId;
  if (profile.tenant_id !== tenantId) {
    res.status(403).json({ error: "Sem permissão" });
    return;
  }
  if (profile.is_default) {
    res.status(400).json({ error: "Não é possível excluir o perfil padrão" });
    return;
  }
  deleteAccessProfile(req.params.id);
  res.status(204).end();
});

// --- Tenants ---

router.get("/tenants", (_req, res) => {
  const tenants = listTenants();
  const result = tenants.map(t => ({
    ...t,
    userCount: listMasterUsers(t.id).length,
  }));
  res.json(result);
});

router.get("/tenants/:id", (req, res) => {
  const tenant = getTenantById(req.params.id);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  res.json({
    ...tenant,
    userCount: listMasterUsers(tenant.id).length,
  });
});

router.post("/tenants", validateBody(createTenantSchema), async (req, res) => {
  const { name, slug: safeSlug, adminName, adminEmail, adminPassword,
    cnpj, inscricaoMunicipal, endereco, cep, municipio, uf, telefone, emailEmpresa } = req.body;

  if (getTenantBySlug(safeSlug)) {
    res.status(409).json({ error: "Já existe uma empresa com esse slug" });
    return;
  }

  const tenant = createTenant({ name, slug: safeSlug });
  tenantContext.run({ tenantId: tenant.id, tenantSlug: tenant.slug }, () => {
    getTenantDb(tenant.slug);
  });

  let admin = null;
  let adminUserId: string | null = null;
  if (adminEmail && adminPassword) {
    const existing = getMasterUserByEmail(adminEmail);
    if (existing) {
      addUserToTenant(existing.id, tenant.id, "admin");
      admin = { id: existing.id, name: existing.name, email: existing.email };
      adminUserId = existing.id;
    } else {
      const passwordHash = await hashPassword(adminPassword);
      const user = createMasterUser({
        tenantId: tenant.id,
        name: adminName || name,
        email: adminEmail,
        passwordHash,
        role: "admin",
      });
      admin = { id: user.id, name: user.name, email: user.email };
      adminUserId = user.id;
    }
  }

  const hasCompanyData = cnpj || inscricaoMunicipal || endereco || cep || municipio || uf || telefone || emailEmpresa;
  if (hasCompanyData) {
    const configUserId = adminUserId || req.session.appUser!.id;
    const fullEndereco = [endereco, municipio && uf ? `${municipio}/${uf}` : municipio || uf].filter(Boolean).join(" — ");
    tenantContext.run({ tenantId: tenant.id, tenantSlug: tenant.slug }, () => {
      upsertTenantConfig(configUserId, {
        razao_social: name,
        cnpj: cnpj ? String(cnpj).replace(/\D/g, "").replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : null,
        inscricao_municipal: inscricaoMunicipal || null,
        endereco: fullEndereco || null,
        cep: cep || null,
        telefone_comercial: telefone || null,
        email_comercial: emailEmpresa || null,
      });
    });
  }

  res.status(201).json({ tenant, admin });
});

router.get("/tenants/:id/empresa", (req, res) => {
  const tenant = getTenantById(req.params.id);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  tenantContext.run({ tenantId: tenant.id, tenantSlug: tenant.slug }, () => {
    const db = getTenantDb(tenant.slug);
    const row = db.prepare("SELECT * FROM tenant_config LIMIT 1").get() as Record<string, unknown> | undefined;
    if (!row) {
      res.json({});
      return;
    }
    res.json({
      cnpj: row.cnpj || "",
      inscricaoMunicipal: row.inscricao_municipal || "",
      endereco: row.endereco || "",
      cep: row.cep || "",
      telefone: row.telefone_comercial || "",
      emailEmpresa: row.email_comercial || "",
    });
  });
});

router.put("/tenants/:id", validateBody(updateTenantSchema), (req, res) => {
  const tenant = getTenantById(req.params.id);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  const { name, slug, cnpj, inscricaoMunicipal, endereco, cep, municipio, uf, telefone, emailEmpresa } = req.body;
  const updated = updateTenant(req.params.id, { name, slug });
  if (!updated) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }

  const hasCompanyData = cnpj !== undefined || inscricaoMunicipal !== undefined || endereco !== undefined || cep !== undefined || telefone !== undefined || emailEmpresa !== undefined;
  if (hasCompanyData) {
    tenantContext.run({ tenantId: updated.id, tenantSlug: updated.slug }, () => {
      const db = getTenantDb(updated.slug);
      const row = db.prepare("SELECT user_id FROM tenant_config LIMIT 1").get() as { user_id: string } | undefined;
      const configUserId = row?.user_id || req.session.appUser!.id;
      const fullEndereco = municipio || uf
        ? [endereco, municipio && uf ? `${municipio}/${uf}` : municipio || uf].filter(Boolean).join(" — ")
        : endereco;
      upsertTenantConfig(configUserId, {
        cnpj: cnpj !== undefined ? (String(cnpj).replace(/\D/g, "").replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") || null) : undefined,
        inscricao_municipal: inscricaoMunicipal !== undefined ? (inscricaoMunicipal || null) : undefined,
        endereco: fullEndereco !== undefined ? (fullEndereco || null) : undefined,
        cep: cep !== undefined ? (cep || null) : undefined,
        telefone_comercial: telefone !== undefined ? (telefone || null) : undefined,
        email_comercial: emailEmpresa !== undefined ? (emailEmpresa || null) : undefined,
      });
    });
  }

  res.json({ ...updated, userCount: listMasterUsers(updated.id).length });
});

router.delete("/tenants/:id", (req, res) => {
  const tenant = getTenantById(req.params.id);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  deleteTenant(req.params.id);
  res.status(204).end();
});

// --- Users for a tenant ---

router.get("/tenants/:id/users", (req, res) => {
  const tenant = getTenantById(req.params.id);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  const users = listMasterUsers(tenant.id);
  const profiles = listAccessProfiles(tenant.id);

  const result = users.map(u => {
    const ut = getUserTenants(u.id).find(t => t.tenant_id === tenant.id);
    const profile = ut?.profile_id ? profiles.find(p => p.id === ut.profile_id) : null;
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      active: u.active,
      profileId: ut?.profile_id || null,
      profileName: profile?.name || null,
    };
  });
  res.json(result);
});

router.post("/tenants/:id/users", validateBody(createTenantUserSchema), async (req, res) => {
  const tenant = getTenantById(req.params.id);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  const { name, email, password, profileId } = req.body;

  const existingUser = getMasterUserByEmail(email);
  if (existingUser) {
    const userTenants = getUserTenants(existingUser.id);
    if (userTenants.some(t => t.tenant_id === tenant.id)) {
      res.status(409).json({ error: "Usuário já pertence a esta empresa" });
      return;
    }
    addUserToTenant(existingUser.id, tenant.id, "colaborador");
    if (profileId) setUserTenantProfile(existingUser.id, tenant.id, profileId);
    res.status(201).json({ id: existingUser.id, name: existingUser.name, email: existingUser.email });
    return;
  }

  const passwordHash = await hashPassword(password);
  const user = createMasterUser({
    tenantId: tenant.id,
    name,
    email,
    passwordHash,
    role: "colaborador",
  });
  if (profileId) setUserTenantProfile(user.id, tenant.id, profileId);
  res.status(201).json({ id: user.id, name: user.name, email: user.email });
});

router.put("/tenants/:tenantId/users/:userId/profile", (req, res) => {
  const { profileId } = req.body || {};
  setUserTenantProfile(req.params.userId, req.params.tenantId, profileId || null);
  res.json({ success: true });
});

router.put("/tenants/:tenantId/users/:userId", validateBody(updateTenantUserSchema), (req, res) => {
  const { active, name, email } = req.body;
  const updates: Record<string, unknown> = {};
  if (active !== undefined) updates.active = active ? 1 : 0;
  if (name !== undefined) updates.name = name;
  if (email !== undefined) updates.email = email;
  if (Object.keys(updates).length > 0) {
    updateMasterUser(req.params.userId, updates as any);
  }
  const user = getMasterUserById(req.params.userId);
  res.json(user ? { id: user.id, name: user.name, email: user.email, active: user.active } : { success: true });
});

router.delete("/tenants/:tenantId/users/:userId", (req, res) => {
  removeUserFromTenant(req.params.userId, req.params.tenantId);
  res.status(204).end();
});

// --- Plans ---

router.get("/plans", (_req, res) => {
  const plans = listPlans();
  res.json(plans.map(p => ({ ...p, modules: JSON.parse(p.modules) })));
});

router.post("/plans", validateBody(createPlanSchema), (req, res) => {
  const { name, slug: safeSlug, modules, maxUsers, priceCents } = req.body;
  if (getPlanBySlug(safeSlug)) {
    res.status(409).json({ error: "Já existe um plano com esse slug" });
    return;
  }
  const validModules = modules.filter((m: string) => SYSTEM_MODULES.some(sm => sm.id === m));
  const plan = createPlan({ name, slug: safeSlug, modules: validModules, maxUsers, priceCents });
  res.status(201).json({ ...plan, modules: JSON.parse(plan.modules) });
});

router.put("/plans/:id", validateBody(updatePlanSchema), (req, res) => {
  const plan = getPlanById(req.params.id);
  if (!plan) {
    res.status(404).json({ error: "Plano não encontrado" });
    return;
  }
  const { name, slug, modules, maxUsers, priceCents, active } = req.body;
  if (slug !== undefined) {
    const existing = getPlanBySlug(slug);
    if (existing && existing.id !== plan.id) {
      res.status(409).json({ error: "Já existe um plano com esse slug" });
      return;
    }
  }
  const validModules = Array.isArray(modules)
    ? modules.filter((m: string) => SYSTEM_MODULES.some(sm => sm.id === m))
    : undefined;
  const updated = updatePlan(req.params.id, {
    name, slug, modules: validModules, maxUsers, priceCents,
    active: active !== undefined ? (active ? 1 : 0) : undefined,
  });
  if (updated) {
    res.json({ ...updated, modules: JSON.parse(updated.modules) });
  } else {
    res.status(404).json({ error: "Plano não encontrado" });
  }
});

// --- Subscriptions ---

router.get("/subscriptions", (_req, res) => {
  const subs = listSubscriptions();
  const tenants = listTenants();
  const plans = listPlans();
  res.json(subs.map(s => ({
    ...s,
    tenantName: tenants.find(t => t.id === s.tenant_id)?.name || "—",
    planName: plans.find(p => p.id === s.plan_id)?.name || "—",
    planModules: (() => { const p = plans.find(p2 => p2.id === s.plan_id); return p ? JSON.parse(p.modules) : []; })(),
  })));
});

router.get("/subscriptions/:tenantId", (req, res) => {
  const sub = getSubscriptionByTenant(req.params.tenantId);
  if (!sub) {
    res.status(404).json({ error: "Assinatura não encontrada" });
    return;
  }
  const plan = getPlanById(sub.plan_id);
  res.json({ ...sub, planName: plan?.name || "—", planModules: plan ? JSON.parse(plan.modules) : [] });
});

router.post("/subscriptions", validateBody(createSubscriptionSchema), (req, res) => {
  const { tenantId, planId, status, trialEndsAt } = req.body;
  const tenant = getTenantById(tenantId);
  if (!tenant) {
    res.status(404).json({ error: "Empresa não encontrada" });
    return;
  }
  const plan = getPlanById(planId);
  if (!plan) {
    res.status(404).json({ error: "Plano não encontrado" });
    return;
  }
  const existing = getSubscriptionByTenant(tenantId);
  if (existing) {
    res.status(409).json({ error: "Esta empresa já possui uma assinatura. Use PUT para atualizar." });
    return;
  }
  const sub = createSubscription({ tenantId, planId, status, trialEndsAt });
  res.status(201).json({ ...sub, planName: plan.name });
});

router.put("/subscriptions/:id", validateBody(updateSubscriptionSchema), (req, res) => {
  const { planId, status, blockedReason } = req.body;
  if (planId) {
    const plan = getPlanById(planId);
    if (!plan) {
      res.status(404).json({ error: "Plano não encontrado" });
      return;
    }
  }
  const updated = updateSubscription(req.params.id, { planId, status, blockedReason });
  if (!updated) {
    res.status(404).json({ error: "Assinatura não encontrada" });
    return;
  }
  const plan = getPlanById(updated.plan_id);
  res.json({ ...updated, planName: plan?.name || "—" });
});

// --- Set password (moved from legacy /admin) ---

router.post("/set-password", validateBody(setPasswordSchema), async (req, res) => {
  const { email, password } = req.body;
  const user = getUserByEmail(email);
  if (!user) {
    res.status(404).json({ error: "Usuário não encontrado" });
    return;
  }
  try {
    await updatePassword(user.id, password);
    res.json({ ok: true, user: { id: user.id, name: user.name, email: user.email } });
  } catch (error) {
    console.error("Erro ao definir senha:", error);
    res.status(500).json({ error: "Falha ao definir senha" });
  }
});

// --- Migrate orphaned booking requests from legacy DB to tenant DBs ---

router.post("/migrate-orphaned-bookings", (_req, res) => {
  const Database = require("better-sqlite3");
  const { databasePath, tenantDbPath } = require("../config/persistence");

  const legacyPath = databasePath();
  let legacyDb;
  try {
    legacyDb = new Database(legacyPath);
  } catch {
    res.json({ ok: true, message: "Banco legado não encontrado. Nada a migrar.", migrated: 0, skipped: 0, duplicates: 0 });
    return;
  }

  let orphanedRequests: any[];
  try {
    orphanedRequests = legacyDb.prepare("SELECT * FROM booking_requests ORDER BY created_at ASC").all();
  } catch {
    legacyDb.close();
    res.json({ ok: true, message: "Tabela booking_requests não existe no banco legado.", migrated: 0, skipped: 0, duplicates: 0 });
    return;
  }

  if (orphanedRequests.length === 0) {
    legacyDb.close();
    res.json({ ok: true, message: "Nenhum booking_request no banco legado.", migrated: 0, skipped: 0, duplicates: 0 });
    return;
  }

  const allTenants = listTenants();
  const userToTenant = new Map<string, { slug: string }>();

  for (const tenant of allTenants) {
    try {
      const tDb = getTenantDb(tenant.slug);
      const settings = tDb.prepare("SELECT user_id FROM booking_settings").all() as { user_id: string }[];
      for (const s of settings) userToTenant.set(s.user_id, { slug: tenant.slug });
    } catch { /* skip */ }
  }

  let migrated = 0;
  let skipped = 0;
  let duplicates = 0;
  const details: string[] = [];

  for (const r of orphanedRequests) {
    let targetSlug = userToTenant.get(r.user_id)?.slug;
    if (!targetSlug && allTenants.length === 1) targetSlug = allTenants[0].slug;
    if (!targetSlug) { skipped++; details.push(`SKIP ${r.id} (${r.client_name})`); continue; }

    const tDb = getTenantDb(targetSlug);
    const existing = tDb.prepare("SELECT id FROM booking_requests WHERE id = ?").get(r.id);
    if (existing) { duplicates++; details.push(`DUP ${r.id}`); continue; }

    tDb.prepare(
      `INSERT INTO booking_requests
       (id, user_id, session_type_id, session_type_name, client_name, client_email,
        client_phone, client_notes, requested_start, requested_end, status,
        google_event_id, manage_token, responded_at, responded_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      r.id, r.user_id, r.session_type_id, r.session_type_name,
      r.client_name, r.client_email, r.client_phone, r.client_notes,
      r.requested_start, r.requested_end, r.status,
      r.google_event_id, r.manage_token, r.responded_at, r.responded_reason, r.created_at,
    );
    migrated++;
    details.push(`OK ${r.id} → ${targetSlug} (${r.client_name}, ${r.status})`);
  }

  if (migrated > 0) {
    const migratedIds = orphanedRequests
      .filter((r: any) => userToTenant.has(r.user_id) || allTenants.length === 1)
      .map((r: any) => r.id);
    if (migratedIds.length > 0) {
      const ph = migratedIds.map(() => "?").join(", ");
      legacyDb.prepare(`DELETE FROM booking_requests WHERE id IN (${ph})`).run(...migratedIds);
    }
  }
  legacyDb.close();

  res.json({ ok: true, total: orphanedRequests.length, migrated, skipped, duplicates, details });
});

router.post("/diagnose-login", (req, res) => {
  const { email } = req.body;
  if (!email) {
    res.status(400).json({ error: "Email obrigatório" });
    return;
  }
  const user = getUserByEmail(email);
  if (!user) {
    res.json({ found: false, message: "Usuário não encontrado no banco de dados" });
    return;
  }
  const activeTenants = getUserTenants(user.id);
  const allTenantLinks = getMasterDb()
    .prepare(`
      SELECT ut.tenant_id, ut.role, ut.active AS link_active,
             t.name AS tenant_name, t.slug AS tenant_slug, t.active AS tenant_active
      FROM user_tenants ut
      JOIN tenants t ON t.id = ut.tenant_id
      WHERE ut.user_id = ?
    `)
    .all(user.id) as Array<{ tenant_id: string; role: string; link_active: number; tenant_name: string; tenant_slug: string; tenant_active: number }>;
  res.json({
    found: true,
    id: user.id,
    name: user.name,
    email: user.email,
    active: user.active === 1,
    hasPassword: Boolean(user.password_hash),
    role: user.role,
    platformRole: user.platform_role || "user",
    activeTenantsCount: activeTenants.length,
    allTenantLinks: allTenantLinks.map(t => ({
      slug: t.tenant_slug,
      name: t.tenant_name,
      role: t.role,
      linkActive: t.link_active === 1,
      tenantActive: t.tenant_active === 1,
    })),
  });
});

// --- Platform metrics ---

router.get("/metrics", (_req, res) => {
  const tenants = listTenants();
  const allUsers = listMasterUsers();
  const activeUsers = allUsers.filter(u => u.active === 1);
  res.json({
    totalTenants: tenants.length,
    totalUsers: allUsers.length,
    activeUsers: activeUsers.length,
    tenantsWithUsers: tenants.map(t => ({
      id: t.id,
      name: t.name,
      slug: t.slug,
      userCount: allUsers.filter(u => u.tenant_id === t.id).length,
    })),
  });
});

export { router as systemAdminRouter };
