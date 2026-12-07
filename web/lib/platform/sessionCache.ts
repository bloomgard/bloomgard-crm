"use client";

import { supabase } from "@/utils/supabaseClient";

/**
 * Browser caches of workspace data must not outlive the person who loaded them: when someone signs
 * out and another person (maybe of another workspace) signs in in the same tab, start empty.
 */
export function clearOnSessionChange(reset: () => void) {
  if (typeof window === "undefined") return;
  supabase.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT" || event === "SIGNED_IN" || event === "USER_UPDATED") reset();
  });
}
