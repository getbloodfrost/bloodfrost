import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/feedback";
import { AppToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api";
import { AuthProvider, useAuth } from "@/lib/auth";
import { router } from "@/router";
import { AuthPage } from "@/views/AuthPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A 4xx answer will not change on a second try.
      retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
      refetchOnWindowFocus: false,
      staleTime: 2_000,
    },
  },
});

function AppGate() {
  const { booting, bootError, retryBoot, resetSessionUI, user, inviteToken } = useAuth();

  if (booting) {
    return (
      <div role="status" className="grid min-h-dvh place-items-center">
        <div className="flex items-center gap-2 text-muted">
          <BrandMark className="animate-pulse" />
          Loading Bloodfrost…
        </div>
      </div>
    );
  }
  if (bootError) {
    return (
      <div className="grid min-h-dvh place-content-center justify-items-center">
        <BrandMark className="size-8" />
        <ErrorState error={new Error(bootError)} onRetry={retryBoot} />
        <Button variant="ghost" size="sm" onClick={resetSessionUI}>
          Sign in again
        </Button>
      </div>
    );
  }
  if (inviteToken || !user) return <AuthPage />;
  // The key remounts every page, so no form or filter state crosses accounts.
  return <RouterProvider key={user.id} router={router} />;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delay={300}>
        <AppToastProvider>
          <AuthProvider>
            <AppGate />
          </AuthProvider>
        </AppToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
