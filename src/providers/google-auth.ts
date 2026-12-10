import { OAuth2Client } from "google-auth-library";

/** What the OIDC check needs from google-auth-library; tests pass a fake (spec v12 R2). */
export interface IdTokenChecker {
  verifyIdToken(o: { idToken: string; audience: string }): Promise<{ getPayload(): { iss?: string; email?: string; email_verified?: boolean } | undefined }>;
}

export const googleIdTokenChecker = (): IdTokenChecker => new OAuth2Client();
