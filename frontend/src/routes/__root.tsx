import {
  Outlet,
  Link,
  createRootRoute,
  useRouter,
  HeadContent,
  Scripts,
  useLocation,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { ClerkProvider, Show, SignIn } from "@clerk/react";
import type { ReactNode } from "react";

import appCss from "../styles.css?url";
import { StoreProvider } from "../lib/store";
import { RoundViewProvider } from "../lib/round-view";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-2xl text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        {/* Development only: the actual error, so it can be reported and fixed. */}
        {import.meta.env.DEV && (
          <pre className="mt-4 max-h-64 overflow-auto rounded-md border bg-muted p-3 text-left text-xs whitespace-pre-wrap">
            {error instanceof Error
              ? `${error.name}: ${error.message}\n\n${(error.stack ?? "").split("\n").slice(0, 8).join("\n")}`
              : String(error)}
          </pre>
        )}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Diligence Live" },
      {
        name: "description",
        content: "AI-coordinated expert interviews for commercial due diligence.",
      },
      { property: "og:title", content: "Diligence Live" },
      {
        property: "og:description",
        content: "AI-coordinated expert interviews for commercial due diligence.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      // No favicon: an empty data URL stops the browser from requesting /favicon.ico.
      { rel: "icon", href: "data:," },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  // The interviewee's link opens without signing in; everything else is for signed-in consultants.
  const interviewee = useLocation({ select: (l) => l.pathname.startsWith("/interview/") });
  const app = (
    // Required: nested routes render in <Outlet />. Removing it breaks all child routes.
    <StoreProvider>
      <RoundViewProvider>
        <Outlet />
      </RoundViewProvider>
    </StoreProvider>
  );
  return (
    <ClerkProvider publishableKey={import.meta.env["VITE_CLERK_PUBLISHABLE_KEY"]}>
      {interviewee ? (
        app
      ) : (
        <>
          <Show when="signed-in">{app}</Show>
          <Show when="signed-out">
            <div className="flex min-h-screen items-center justify-center bg-background px-4">
              <SignIn routing="hash" />
            </div>
          </Show>
        </>
      )}
    </ClerkProvider>
  );
}
