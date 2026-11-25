export type SignatureFailure =
  'missing_header' | 'malformed_header' | 'signature_mismatch' | 'timestamp_out_of_tolerance';

export type SignatureResult = { valid: true } | { valid: false; reason: SignatureFailure };

export const accepted: SignatureResult = { valid: true };

export const rejected = (reason: SignatureFailure): SignatureResult => ({ valid: false, reason });
