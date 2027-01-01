import { Suspense } from "react";

import { LoginForm } from "@/components/auth/login-form";

export default function LoginPage() {
  return (
    <main className="flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="motion-block-in space-y-1.5 text-center">
          <h1 className="font-ui text-2xl font-medium tracking-tight">Chatbot</h1>
          <p className="text-muted-foreground font-ui text-xs tracking-wide">
            Sign in to continue
          </p>
        </div>
        <Suspense>
          <LoginForm />
        </Suspense>
      </div>
    </main>
  );
}
