/** Matrice de permissions applicative. La RLS reste la barrière finale côté base. */
export const ROLES = ["admin", "direction", "chef_projet", "technicien", "finance", "lecture"] as const;
export type Role = (typeof ROLES)[number];

export const CAPABILITIES = {
  "settings.manage": ["admin"],
  "members.manage": ["admin"],
  "entities.manage": ["admin", "direction"],
  "audit.view": ["admin", "direction"],
  "business.view": ["admin", "direction", "chef_projet", "lecture"],
  "business.edit": ["admin", "direction", "chef_projet"],
  "projects.view": ["admin", "direction", "chef_projet", "technicien", "finance", "lecture"],
  "projects.create": ["admin", "direction", "chef_projet"],
  "biomedical.view": ["admin", "direction", "chef_projet", "technicien", "lecture"],
  "biomedical.edit": ["admin", "direction", "chef_projet", "technicien"],
  /** Validation qualité, autorisation d'exploitation, plans de maintenance (la RLS limite au périmètre géré) */
  "biomedical.validate": ["admin", "direction", "chef_projet"],
  "field.use": ["admin", "direction", "chef_projet", "technicien"],
  "finance.view": ["admin", "direction", "finance"],
  "finance.edit": ["admin", "finance"],
  /** Onglet Finances d'un projet (la RLS limite le chef de projet à ses projets) */
  "finance.project": ["admin", "direction", "finance", "chef_projet"],
  "purchases.view": ["admin", "direction", "chef_projet", "finance", "lecture"],
  "purchases.edit": ["admin", "direction", "chef_projet", "finance"],
  /** Approbation des commandes : direction (décision V1, seuil 0 : toute commande) */
  "purchases.approve": ["admin", "direction"],
  /** Envoi d'une commande approuvée au fournisseur */
  "purchases.send": ["admin", "direction", "finance"],
  "resources.view": ["admin", "direction", "chef_projet", "technicien", "finance", "lecture"],
  "resources.edit": ["admin", "direction", "chef_projet"],
  /** RH projets : fiches personnes et affectations (chef de projet : ses projets) */
  "hr.view": ["admin", "direction", "finance", "chef_projet"],
  /** Coûts salariaux individuels et gestion des fiches RH */
  "hr.costs": ["admin", "direction", "finance"],
  "inbox.use": ["admin", "direction", "chef_projet", "finance"],
  /** Issues K'Inbox qui écrivent dans un projet (action, rapport au journal) : rôles ayant l'écriture projet en base (app.can_write) */
  "inbox.attach": ["admin", "direction", "chef_projet"],
} as const satisfies Record<string, readonly Role[]>;

export type Capability = keyof typeof CAPABILITIES;

export function can(role: Role | null | undefined, capability: Capability): boolean {
  if (!role) return false;
  return (CAPABILITIES[capability] as readonly Role[]).includes(role);
}

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}
