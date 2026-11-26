export interface Person {
  id: number;
  email: string;
  verified: boolean;
}
export declare const PEOPLE: Record<'owner' | 'second' | 'unverified' | 'unlisted', Person>;
export declare const ALLOWED_IDS: string;
