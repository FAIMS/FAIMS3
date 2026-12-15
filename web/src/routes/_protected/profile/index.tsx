// SPDX-License-Identifier: Apache-2.0
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {List, ListDescription, ListItem, ListLabel} from '@/components/ui/list';
import {config} from '@/constants';
import {User} from '@/context/auth-provider';
import {useRequiredUser} from '@/hooks/auth-hooks';
import {useBreadcrumbUpdate} from '@/hooks/use-breadcrumbs';
import {createFileRoute, Link} from '@tanstack/react-router';
import {CheckCircle, Key, ShieldAlert, XCircle} from 'lucide-react';
import React, {useMemo} from 'react';

export const Route = createFileRoute('/_protected/profile/')({
  component: RouteComponent,
});

const userFields: {
  field: 'id' | 'name' | 'isVerified';
  label: string;
  render?: (data: any) => React.ReactNode;
}[] = [
  {field: 'id', label: 'Email'},
  {field: 'name', label: 'Name'},
  {
    field: 'isVerified',
    label: 'Email Verification',
    render: v => {
      if (v) {
        return (
          <div className="flex items-center justify-start gap-2">
            <p>Your email address is verified!</p>
            <CheckCircle className="h-5 w-5 text-green-500" />
          </div>
        );
      } else {
        return (
          <div className="flex items-center justify-start gap-2">
            <p>Your email address is not verified.</p>
            <XCircle className="h-5 w-5 text-red-500" />
          </div>
        );
      }
    },
  },
];

/**
 * RouteComponent component renders the user's profile page.
 * It displays a card with the user's profile information and a button to copy the bearer token.
 * The bearer token can be used to authenticate in scripts that use the API.
 * @returns {JSX.Element} The rendered RouteComponent component.
 */
function RouteComponent() {
  const user = useRequiredUser();

  // breadcrumbs addition
  const paths = useMemo(
    () => [
      {
        path: '/profile',
        label: 'User Profile',
      },
    ],
    []
  );

  useBreadcrumbUpdate({
    isLoading: false,
    paths,
  });

  /**
   * Redirects to the change password page with the appropriate username and redirect URL
   */
  const handleChangePassword = () => {
    // Get the username (email) from the user object
    const username = user.user.id;

    // Create the redirect URL back to the profile page
    const redirectUrl = config.webUrl + '/profile';

    // Build the URL for the change password page
    const changePasswordUrl = `${config.apiUrl}/change-password?username=${encodeURIComponent(username)}&redirect=${encodeURIComponent(redirectUrl)}`;

    // Navigate to the change password page
    window.location.href = changePasswordUrl;
  };

  return (
    <div className="flex flex-col gap-6">
      <h1
        className="text-2xl font-semibold tracking-tight"
        data-testid="web-profile-heading"
      >
        User Profile
      </h1>
      <div className="flex lg:flex-row flex-col gap-4">
        <Card className="flex-1">
          <List>
            {userFields.map(({field, label, render}) => (
              <ListItem key={field}>
                <ListLabel>{label}</ListLabel>
                <ListDescription>
                  {render ? render(user.user[field]) : user.user[field]}
                </ListDescription>
              </ListItem>
            ))}
          </List>
        </Card>

        <Card className="flex-1">
          <ListItem className="flex flex-col gap-2">
            <ListLabel className="flex items-center gap-2">
              <Key size={18} />
              <span>Password</span>
            </ListLabel>
            <ListDescription>
              Click the button below to change the password for your account.
            </ListDescription>
            <Button
              variant="outline"
              onClick={handleChangePassword}
              className="mt-2"
              data-testid="web-profile-change-password-button"
            >
              Change Password
            </Button>
          </ListItem>
        </Card>
        <Card className="flex-1">
          <ListItem className="flex flex-col gap-2">
            <ListLabel className="flex items-center gap-2">
              <ShieldAlert size={18} />
              <span>Long-Lived API Tokens</span>
            </ListLabel>
            <ListDescription>
              Click below to manage your long-lived API tokens. A long-lived
              token can be used for programmatic access to the system APIs.
            </ListDescription>
            <Link
              to="/profile/long-lived-tokens"
              data-testid="web-profile-tokens-link"
            >
              <Button variant="outline" className="mt-2">
                Manage Long-Lived Tokens
              </Button>
            </Link>
          </ListItem>
        </Card>
      </div>
    </div>
  );
}
