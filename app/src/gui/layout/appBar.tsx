// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: navbar.tsx
 * Description:
 *   This contains the navbar React component, which allows users to navigate
 *   throughout the app.
 */

import AccountCircleIcon from '@mui/icons-material/AccountCircle';
import AccountTree from '@mui/icons-material/AccountTree';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import DashboardIcon from '@mui/icons-material/Dashboard';
import DescriptionIcon from '@mui/icons-material/Description';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import FeedbackIcon from '@mui/icons-material/Feedback';
import MenuIcon from '@mui/icons-material/Menu';
import SettingsIcon from '@mui/icons-material/Settings';
import MapIcon from '@mui/icons-material/Map';
import {
  Box,
  CircularProgress,
  IconButton,
  ListItemButton,
  AppBar as MuiAppBar,
  styled,
  Toolbar,
} from '@mui/material';
import Collapse from '@mui/material/Collapse';
import CssBaseline from '@mui/material/CssBaseline';
import Divider from '@mui/material/Divider';
import Drawer from '@mui/material/Drawer';
import List from '@mui/material/List';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import React, {useState} from 'react';
import {Link as RouterLink} from 'react-router-dom';
import {config} from '../../buildconfig';
import * as ROUTES from '../../constants/routes';
import {
  selectActiveUser,
  selectIsAuthenticated,
} from '../../context/slices/authSlice';
import {
  Project,
  selectActiveServerProjects,
} from '../../context/slices/projectSlice';
import {useAppSelector} from '../../context/store';
import SystemAlert from '../components/alert';
import {AppBarHeading} from '../components/app-bar/app-bar-heading';
import AppBarAuth from '../components/authentication/appbarAuth';
import FeedbackDialog from '../components/feedback/FeedbackDialog';
import SyncStatus from '../../sync/sync-state';

const drawerWidth = 240;

/**
 * Represents the properties for a menu list item.
 */
type ProjectListItemProps = {
  title: string;
  icon: any;
  to: string;
  disabled: boolean;
};

/**
 * Represents the type of icon used in the navigation menu.
 */
type IconType =
  | undefined
  | string
  | number
  | React.ReactElement<any, string | React.JSXElementConstructor<any>>;

type MenuItemProps = {
  nested?: any;
  title: string;
  to: string;
  disabled: boolean;
  icon: IconType;
};

/**
 * Retrieves a list of nested menu items to be displayed in the navigation menu.
 */
function getNestedProjects(pouchProjectList: Project[]) {
  const projectListItems: ProjectListItemProps[] = [];
  pouchProjectList.map(project_info => {
    // Only show activated projects in the side bar
    if (!project_info.isActivated) {
      return;
    }
    projectListItems.push({
      title: project_info.name,
      icon: <DescriptionIcon />,
      to: ROUTES.getNotebookRoute({
        serverId: project_info.serverId,
        projectId: project_info.projectId,
      }),
      disabled: false,
    });
  });
  return {
    title: `${config.notebookNamePluralCapitalized}`,
    icon: <AccountTree />,
    nested: projectListItems,
    to: ROUTES.NOTEBOOK_LIST_ROUTE,
    disabled: false,
  };
}

/**
 * MainAppBar component handles the display of the navigation drawer and the app bar.
 * It includes top menu items, bottom menu items, and conditional rendering based on authentication status.
 * This version uses inline sx props for styling.
 */
export default function MainAppBar() {
  const isAuthenticated = useAppSelector(selectIsAuthenticated);
  //const activeServerId = useAppSelector(selectActiveServerId);
  const projectList = useAppSelector(selectActiveServerProjects);
  const activeUser = useAppSelector(selectActiveUser);
  const servers = useAppSelector(state => state.projects.servers);
  const activeServerInfo = activeUser
    ? servers[activeUser.serverId]
    : undefined;

  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [feedbackOpen, setFeedbackOpen] = useState<boolean>(false);
  const toggle = () => setIsOpen(!isOpen);
  const openFeedback = () => {
    setIsOpen(false);
    setFeedbackOpen(true);
  };

  const topMenuItems: Array<MenuItemProps> = [
    {
      title: 'Home',
      icon: <DashboardIcon />,
      to: ROUTES.INDEX,
      disabled: !isAuthenticated,
    },
    projectList === null
      ? {
          title: `Loading ${config.notebookNamePlural}...`,
          icon: <AccountTree />,
          to: '/',
          disabled: true,
        }
      : isAuthenticated
        ? getNestedProjects(projectList)
        : {
            title: `Active ${config.notebookNamePluralCapitalized}`,
            icon: <AccountTree />,
            to: '/',
            disabled: true,
          },
  ];

  const bottomMenuItems: Array<MenuItemProps> = [
    {
      title: 'About Build',
      icon: <SettingsIcon />,
      to: ROUTES.ABOUT_BUILD,
      disabled: false,
    },
  ];
  if (config.offlineMaps)
    bottomMenuItems.push({
      title: 'Manage Maps',
      icon: <MapIcon />,
      to: ROUTES.OFFLINE_MAPS,
      disabled: false,
    });

  if (isAuthenticated)
    bottomMenuItems.push({
      title: 'Sign out',
      icon: <AccountCircleIcon />,
      to: ROUTES.SIGN_IN,
      disabled: false,
    });
  else
    bottomMenuItems.push({
      title: 'Sign out',
      icon: <AccountCircleIcon />,
      to: '/',
      disabled: true,
    });

  const [nestedMenuOpen, setNestedMenuOpen] = useState<{
    [key: string]: boolean;
  }>({Projects: false});

  // A div that has the same height as the AppBar to offset content below it
  const Offset = styled('div')(({theme}) => theme.mixins.toolbar);

  return (
    <React.Fragment>
      <div style={{display: 'flex', boxShadow: 'none'}}>
        <CssBaseline />
        <MuiAppBar
          id="app-bar" // ID used for calculating scroll offset in TabbedSections.tsx
          position="fixed"
          sx={{
            boxShadow: 'none',
            paddingTop: 'env(safe-area-inset-top)',
            paddingLeft: 'env(safe-area-inset-left)',
          }}
        >
          <Toolbar>
            <IconButton
              color="inherit"
              aria-label="open drawer"
              onClick={toggle}
              edge="start"
              sx={{
                mr: 0,
                paddingLeft: 1,
                paddingRight: 1,
                display: isOpen ? 'hidden' : 'flex',
              }}
            >
              <MenuIcon />
            </IconButton>
            <AppBarHeading link={ROUTES.INDEX} />
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                overflow: 'hidden',
              }}
            >
              {isAuthenticated ? <SyncStatus /> : ''}
              <AppBarAuth onOpenFeedback={openFeedback} />
            </div>
          </Toolbar>
        </MuiAppBar>
        <Offset />
        <Drawer
          sx={{
            width: drawerWidth,
            flexShrink: 0,
            zIndex: 1500,
          }}
          variant="temporary"
          anchor="left"
          open={isOpen}
          onClose={toggle}
          slotProps={{
            paper: {
              sx: {
                width: drawerWidth,
                height: '100vh',
                boxShadow: '2px 0 10px rgba(0, 0, 0, 0.3)',
                borderRight: '1px solid rgba(0, 0, 0, 0.1)',
                // bottom menu items above Android overlay nav bars.
                paddingBottom: 'env(safe-area-inset-bottom, 0px)',
              },
            },
          }}
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              px: 1,
              minHeight: '64px',
              justifyContent: 'flex-end',
            }}
          >
            <IconButton onClick={toggle} size="large">
              <ChevronLeftIcon />
            </IconButton>
          </Box>
          <Divider />

          <List>
            {topMenuItems.map((item: MenuItemProps) => {
              return Object.prototype.hasOwnProperty.call(item, 'nested') ? (
                <React.Fragment key={'menuItem' + item.title}>
                  <ListItemButton
                    onClick={() => {
                      setNestedMenuOpen(prevNestedMenuOpen => ({
                        ...prevNestedMenuOpen,
                        [item.title]: !prevNestedMenuOpen[item.title],
                      }));
                    }}
                    disabled={item.disabled}
                  >
                    <ListItemIcon>{item.icon}</ListItemIcon>
                    <ListItemText
                      sx={{
                        '& .MuiListItemText-primary': {
                          fontSize: '1.1rem',
                          fontWeight: 'bold',
                          color: 'rgba(0, 0, 0, 0.54)',
                        },
                      }}
                    >
                      {item.title}{' '}
                    </ListItemText>
                    {item.nested === null || item.nested === undefined ? (
                      <CircularProgress size={12} thickness={4} />
                    ) : item.nested.length > 0 ? (
                      nestedMenuOpen[item.title] ? (
                        <ExpandLess />
                      ) : (
                        <ExpandMore />
                      )
                    ) : null}
                  </ListItemButton>
                  <Collapse
                    in={nestedMenuOpen[item.title]}
                    timeout="auto"
                    unmountOnExit
                    key={'menuItemCollapse' + item.title}
                  >
                    <List component="div" disablePadding dense={true}>
                      {item.nested.map(
                        (nestedItem: {
                          icon: IconType;
                          title: string;
                          to: string;
                        }) => (
                          <ListItemButton
                            sx={{pl: 4}}
                            key={
                              'nestedMenuItem' + item.title + nestedItem.title
                            }
                            to={nestedItem.to}
                            component={RouterLink}
                            disabled={item.disabled}
                            onClick={toggle}
                          >
                            <ListItemIcon>{nestedItem.icon}</ListItemIcon>
                            <ListItemText
                              sx={{
                                '& .MuiListItemText-primary': {
                                  fontSize: '1.1rem',
                                  fontWeight: 'bold',
                                  color: 'rgba(0, 0, 0, 0.54)',
                                },
                              }}
                              primary={nestedItem.title}
                            />
                          </ListItemButton>
                        )
                      )}
                    </List>
                  </Collapse>
                </React.Fragment>
              ) : (
                <ListItemButton
                  key={item.title}
                  to={item.to}
                  component={RouterLink}
                  disabled={item.disabled}
                  onClick={toggle}
                >
                  <ListItemIcon>{item.icon}</ListItemIcon>
                  <ListItemText
                    sx={{
                      '& .MuiListItemText-primary': {
                        fontSize: '1.1rem',
                        fontWeight: 'bold',
                        color: 'rgba(0, 0, 0, 0.54)',
                      },
                    }}
                    primary={item.title}
                  />
                </ListItemButton>
              );
            })}
          </List>
          <Box sx={{mt: 'auto'}}>
            <Divider />
            <List
              sx={theme => ({
                borderTop: `1px solid ${theme.palette.divider}`,
                py: 2,
              })}
            >
              {activeUser && (
                <ListItemButton
                  data-testid="app-nav-feedback"
                  onClick={openFeedback}
                >
                  <ListItemIcon>
                    <FeedbackIcon />
                  </ListItemIcon>
                  <ListItemText
                    sx={{
                      '& .MuiListItemText-primary': {
                        fontSize: '1.1rem',
                        fontWeight: 'bold',
                        color: 'rgba(0, 0, 0, 0.54)',
                      },
                    }}
                    primary="Send feedback"
                  />
                </ListItemButton>
              )}
              {bottomMenuItems.map(
                (item: {
                  title: string;
                  icon: IconType;
                  disabled: boolean;
                  to: any;
                }) => (
                  <ListItemButton
                    key={item.title}
                    disabled={item.disabled}
                    to={item.to}
                    component={RouterLink}
                    onClick={toggle}
                  >
                    <ListItemIcon>{item.icon}</ListItemIcon>
                    <ListItemText
                      sx={{
                        '& .MuiListItemText-primary': {
                          fontSize: '1.1rem',
                          fontWeight: 'bold',
                          color: 'rgba(0, 0, 0, 0.54)',
                        },
                      }}
                      primary={item.title}
                    />
                  </ListItemButton>
                )
              )}
            </List>
          </Box>
        </Drawer>
      </div>
      {activeUser?.token && (
        <FeedbackDialog
          open={feedbackOpen}
          onClose={() => setFeedbackOpen(false)}
          conductorUrl={activeServerInfo?.serverUrl ?? ''}
          token={activeUser.token}
        />
      )}
      <SystemAlert />
    </React.Fragment>
  );
}
