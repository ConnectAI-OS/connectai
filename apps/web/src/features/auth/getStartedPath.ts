import { useAuthMode } from "@/context/RuntimeConfigContext";

export function usePublicGetStartedPath(): "/login" | "/signup" {
  return useAuthMode() === "local" ? "/login" : "/signup";
}
