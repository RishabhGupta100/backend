export const ROLES = {
  admin: {
    label: 'Admin',
    description: 'Full admin access to overview, users, plans, integrations, team, and audit log.',
    permissions: ['overview.read', 'users.read', 'users.manage', 'users.delete', 'integrations.read', 'integrations.manage', 'plans.manage', 'team.manage', 'audit.read'],
  },
};
export const can = (role, permission) => Boolean(ROLES[role]?.permissions.includes(permission));
