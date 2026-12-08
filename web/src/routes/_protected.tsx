// SPDX-License-Identifier: Apache-2.0
import {ImpersonationBanner} from '@/components/alerts/impersonation-banner';
import {VerificationAlertComponent} from '@/components/alerts/verification-alert';
import Breadcrumbs from '@/components/breadcrumbs';
import {LogoIcon} from '@/components/logo';
import {ModeToggle} from '@/components/mode-toggle';
import {SessionExpiredOverlay} from '@/components/session-expired-overlay';
import {AppSidebar} from '@/components/side-bar/app-sidebar';
import {Button} from '@/components/ui/button';
import {Dialog} from '@/components/ui/dialog';
import {SidebarInset, SidebarProvider} from '@/components/ui/sidebar';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {config} from '@/constants';
import {enterProtectedRoute, useAuth} from '@/context/auth-provider';
import {signinPathForExpiredSession} from '@/lib/signin';
import {useRequestVerify} from '@/hooks/queries';
import {createFileRoute, Outlet} from '@tanstack/react-router';
import {FeedbackButton} from '@/components/feedback/feedback-dialog';
import {ExternalLinkIcon} from 'lucide-react';
import {toast} from 'sonner';

interface TokenParams {
  exchangeToken?: string;
  // we ignore this - but it's still there
  serverId?: string;
}

/**
 * Route component renders the protected route with a sidebar.
 * It displays the sidebar with the user's profile and logout button.
 *
 * @returns {JSX.Element} The rendered Route component.
 */
export const Route = createFileRoute('/_protected')({
  // We may not always have these - could be stored instead
  validateSearch: (search: Record<string, string>): Partial<TokenParams> => ({
    exchangeToken: search.exchangeToken,
    serverId: search.serverId,
  }),
  beforeLoad: async ({
    context: {
      auth: {bootstrap, getUserDetails},
    },
    search: {exchangeToken},
  }) => {
    const decision = await enterProtectedRoute({
      exchangeToken,
      bootstrap,
      getUserDetails,
    });
    if (decision === 'signin') {
      window.location.href = signinPathForExpiredSession(null);
      return;
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  const {user, isAuthenticated, isExpired} = useAuth();
  const {mutate: verify, isPending: verifyLoading} = useRequestVerify();

  const verification = {
    showNeedsVerification: user && !user.user.isVerified,
    email: user?.user.email,
  };

  // Show the SessionExpiredOverlay instead of redirecting immediately
  if (!isAuthenticated || isExpired()) {
    return <SessionExpiredOverlay />;
  }

  return (
    <Dialog>
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset>
          <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-[[data-collapsible=icon]]/sidebar-wrapper:h-12">
            <div className="flex w-full items-center justify-between gap-4 px-4">
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                <Breadcrumbs />
              </div>
              <div className="flex shrink-0">
                {config.docsUrl && (
                  <Button variant="outline" className="mr-2 p-2">
                    <a href={config.docsUrl} target="_blank">
                      <span className="align-middle font-semibold">
                        Documentation{' '}
                      </span>
                      <ExternalLinkIcon className="inline-block" />
                    </a>
                  </Button>
                )}
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      {/* asChild and span here avoids a DOM nesting issue with TooltipTrigger */}
                      <span>
                        <Button variant="outline" className="mr-2 p-2">
                          <a href={config.appUrl} target="_blank">
                            <span className="mr-2">
                              <LogoIcon size={24} />
                            </span>
                            <span className="align-middle font-semibold">
                              {config.appShortName} App{' '}
                            </span>
                            <ExternalLinkIcon className="inline-block" />
                          </a>
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent className="w-32 text-balance">
                      Open the {config.appName} data collection app in a new
                      window
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                {user && (
                  <FeedbackButton
                    source="web"
                    token={user.token}
                    testId="web-feedback-button"
                  />
                )}
                <ModeToggle />
              </div>
            </div>
          </header>

          <div
            className="flex flex-1 flex-col gap-4 p-4 pt-0"
            data-testid="web-main"
          >
            <ImpersonationBanner />
            {verification.showNeedsVerification && (
              <VerificationAlertComponent
                email={verification.email ?? 'Unknown'}
                isLoading={verifyLoading}
                onRequestVerification={() => {
                  user &&
                    verify(
                      {user},
                      {
                        onSuccess: () => {
                          toast.success(
                            'Successfully sent verification email.'
                          );
                        },
                        onError: error => {
                          toast.error(
                            'Failed to send verification email. Error: ' +
                              error.message
                          );
                        },
                      }
                    );
                }}
              />
            )}
            <Outlet />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </Dialog>
  );
}
