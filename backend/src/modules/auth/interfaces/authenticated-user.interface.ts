export const userFields = { id: true, email: true, name: true, active: true, admin: true } as const;

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  active: boolean;
  admin: boolean;
}
