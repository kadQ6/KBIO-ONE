import type { Capability } from "@/lib/auth/permissions";

export interface NavItem {
  key: "today" | "business" | "projects" | "purchases" | "biomedical" | "finance" | "resources" | "inbox" | "field" | "assistant" | "settings";
  href: string;
  icon: string;
  capability?: Capability;
  group: "main" | "secondary";
  /** Groupe visuel du menu (2026-12-11) : pilotage, développement & gestion, opérations techniques, espace de travail. */
  section?: NavSection;
}

export type NavSection = "pilotage" | "gestion" | "operations" | "travail";
export const NAV_SECTIONS: NavSection[] = ["pilotage", "gestion", "operations", "travail"];

/**
 * Les dix pages (2026-12-06), présentées en quatre groupes (2026-12-11, demande utilisateur) sans changer les routes :
 * Pilotage · Développement & gestion · Opérations techniques · Espace de travail. Paramètres à part.
 */
export const NAV: NavItem[] = [
  { key: "today", href: "/today", icon: "sun", group: "main", section: "pilotage" },
  { key: "projects", href: "/projects", icon: "folder", capability: "projects.view", group: "main", section: "pilotage" },
  { key: "business", href: "/business", icon: "briefcase", capability: "business.view", group: "main", section: "gestion" },
  { key: "purchases", href: "/purchases", icon: "cart", capability: "purchases.view", group: "main", section: "gestion" },
  { key: "finance", href: "/finance", icon: "wallet", capability: "finance.view", group: "main", section: "gestion" },
  { key: "biomedical", href: "/biomedical", icon: "stethoscope", capability: "biomedical.view", group: "main", section: "operations" },
  { key: "field", href: "/field", icon: "wrench", capability: "field.use", group: "main", section: "operations" },
  { key: "resources", href: "/resources", icon: "users", capability: "resources.view", group: "main", section: "travail" },
  { key: "inbox", href: "/inbox", icon: "inbox", capability: "inbox.use", group: "main", section: "travail" },
  { key: "assistant", href: "/assistant", icon: "sparkles", capability: "projects.view", group: "main", section: "travail" },
  { key: "settings", href: "/settings", icon: "settings", capability: "settings.manage", group: "secondary" },
];

/** Entrées du menu « + Nouveau ». N'y ajouter qu'un parcours réellement implémenté. */
export interface NewItem { labelKey: string; href: string; capability: Capability }
export const NEW_ITEMS: NewItem[] = [
  { labelKey: "projects.new", href: "/projects?new=1", capability: "projects.create" },
  { labelKey: "business.newOpportunity", href: "/business?new=1", capability: "business.edit" },
  { labelKey: "projects.newAction", href: "/today?newAction=1", capability: "projects.view" },
  { labelKey: "bio.equipment.new", href: "/biomedical?new=equipment", capability: "biomedical.edit" },
  { labelKey: "bio.itv.new", href: "/biomedical?view=interventions&new=intervention", capability: "biomedical.edit" },
  { labelKey: "inbox.capture.button", href: "/inbox?capture=1", capability: "inbox.use" },
  { labelKey: "resources.newOrganization", href: "/resources?tab=organizations&new=1", capability: "resources.edit" },
  { labelKey: "resources.newContact", href: "/resources?tab=contacts&new=1", capability: "resources.edit" },
  { labelKey: "settings.entity.new", href: "/settings/entities?new=1", capability: "entities.manage" },
  { labelKey: "settings.member.invite", href: "/settings/members?invite=1", capability: "members.manage" },
];
