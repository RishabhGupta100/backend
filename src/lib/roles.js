export const ROLES = {
  super_admin: {
    label: 'Super admin',
    description: 'Full access, including API keys and team members.',
    permissions: ['overview.read', 'users.read', 'users.manage', 'users.delete', 'integrations.read', 'integrations.manage', 'team.manage', 'audit.read'],
  },
  admin: {
    label: 'Admin',
    description: 'Manages users and reads the audit log. Sees integration status but cannot change keys.',
    permissions: ['overview.read', 'users.read', 'users.manage', 'integrations.read', 'audit.read'],
  },
  support: {
    label: 'Support',
    description: 'Looks up users to help them. Cannot change anything.',
    permissions: ['overview.read', 'users.read'],
  },
  analyst: {
    label: 'Analyst',
    description: 'Sees overall numbers only, with no personal data.',
    permissions: ['overview.read'],
  },
};
export const can = (role, permission) => Boolean(ROLES[role]?.permissions.includes(permission));
