// What a signed-in person may do in the dashboard. This is the one place the
// rule lives: pages and components ask can(), they do not compare role names.
//
// It decides only what to show. The backend decides what is allowed, and
// refuses a call the role may not make with 403 role_required.
//
// No server-only here: client components import the types.

export type Role = "viewer" | "approver" | "admin";

// "approve": answer an approval request. "admin": everything else that
// changes something, and reading keys.
export type Ability = "approve" | "admin";

const ALLOWED: Record<Ability, readonly Role[]> = {
  approve: ["approver", "admin"],
  admin: ["admin"],
};

export function can(role: Role, ability: Ability): boolean {
  return ALLOWED[ability].includes(role);
}

// The role from a backend answer or an old cookie. A missing role means an
// admin: a key sign-in, a session from before roles, or an older backend. A
// value this dashboard does not know gets the least.
export function toRole(value: unknown): Role {
  if (value === undefined || value === null) return "admin";
  return value === "admin" || value === "approver" || value === "viewer" ? value : "viewer";
}

const LABELS: Record<Role, string> = { viewer: "Viewer", approver: "Approver", admin: "Admin" };

export function roleLabel(role: Role): string {
  return LABELS[role];
}

// For sentences such as "You are signed in as a viewer".
export function roleWithArticle(role: Role): string {
  return role === "viewer" ? "a viewer" : `an ${role}`;
}
