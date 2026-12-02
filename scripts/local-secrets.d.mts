export declare const DIRECTORY: string;
export declare const FILES: string[];
export declare const API_ORIGIN: string;
export declare const WEB_ORIGIN: string;
export declare function buildLocalEnv(
  postgres: { user: string; password: string; database: string },
  random?: (size: number) => Buffer,
): Record<string, string>;
export declare function postgresFrom(envText: string): {
  user: string;
  password: string;
  database: string;
};
