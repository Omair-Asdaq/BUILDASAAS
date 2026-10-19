export interface User {
  id: string;
  name: string;
  email: string;
  lastActiveAt: Date;
}

export interface Invoice {
  id: string;
  userId: string | null;
  customerName: string;
  amountCents: number;
  issuedAt: Date;
}
