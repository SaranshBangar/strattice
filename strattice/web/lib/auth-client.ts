"use client";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();
export const {
  signIn,
  signUp,
  signOut,
  deleteUser,
  useSession,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
} = authClient;
