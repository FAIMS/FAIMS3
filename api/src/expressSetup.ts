// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: core.ts
 * Description:
 *   This module exports the configuration of the build, including things like
 *   which server to use and whether to include test data
 */

import cookieSession from 'cookie-session';
import cors from 'cors';
import express, {
  ErrorRequestHandler,
  NextFunction,
  Request,
  Response,
} from 'express';
import {ExpressHandlebars} from 'express-handlebars';
import RateLimit from 'express-rate-limit';
import handlebars from 'handlebars';
import morgan from 'morgan';
import passport from 'passport';
import flash from 'req-flash';
import {addAuthPages} from './auth/authPages';
import {addAuthRoutes} from './auth/authRoutes';
import {registerAuthProviders} from './auth/strategies/applyStrategies';
import {config} from './buildconfig';
import {isCorsOriginAllowed} from './corsAllowlist';
import {
  databaseValidityReport,
  initialiseDbAndKeys,
  verifyCouchDBConnection,
} from './couchdb';

// use swaggerUI to display the UI documentation
// need this workaround to have the swagger-ui-dist package
// load our swagger.json rather than the petstore
// https://github.com/swagger-api/swagger-ui/issues/5710
const pathToSwaggerUi = require('swagger-ui-dist').getAbsoluteFSPath();

import {readFileSync} from 'fs';
import {join} from 'path';

const indexContent = readFileSync(
  join(pathToSwaggerUi, 'swagger-initializer.js')
)
  .toString()
  .replace('https://petstore.swagger.io/v2/swagger.json', '/swagger.json');

// Workaround done

import markdownit from 'markdown-it';
import {api as resetPasswordApi} from './api/emailReset';
import {api as invitesApi} from './api/invites';
import {api as longLivedApi} from './api/longLivedTokens';
import {api as mapAssetsApi} from './api/mapAssets';
import {api as notebookApi} from './api/notebooks';
import {api as teamsApi} from './api/teams';
import {api as templatesApi} from './api/templates';
import {api as tombstonesApi} from './api/tombstones';
import {api as usersApi} from './api/users';
import {api as adminStatsApi} from './api/adminStats';
import {api as utilityApi} from './api/utilities';
import {api as emailVerifyApi} from './api/verificationChallenges';
import {api as feedbackApi} from './api/feedback';
import {createHealthApp, READY_PATH} from './healthApp';
import {startBugsnag} from './bugsnag';
import patch from './utils/patchExpressAsync';

// This must occur before express app is used
patch();

const IS_TEST = process.env.NODE_ENV === 'test';

// Bugsnag setup. Production boot starts the client in index.ts before
// migrate; tests import this module without going through index, so start
// here too (idempotent).
import Bugsnag from '@bugsnag/js';

const bugsnagEnabled = startBugsnag();

// Bugsnag comes first - passes through
let bugsnagMiddleware: ReturnType<typeof Bugsnag.getPlugin> | undefined;
if (bugsnagEnabled) {
  bugsnagMiddleware = Bugsnag.getPlugin('express');
  if (!bugsnagMiddleware) {
    throw new Error(
      'Bugsnag middleware could not be retrieved! Despite it being started.'
    );
  }
}

// Setup rate limiter (first - as we want to limit all requests)
export const RATE_LIMITER = RateLimit({
  windowMs: config.rateLimiterWindowMs,
  max: config.rateLimiterPerWindow,
  message: 'Too many requests from this IP, please try again after 10 minutes',
  // Return rate limit info in the `RateLimit-*` headers
  standardHeaders: true,
  // Disable the `X-RateLimit-*` headers
  legacyHeaders: true,
});

const handlebarsConfig = {
  helpers: {
    markdown: (aString: string) => {
      let htmlText = markdownit().render(aString);
      // add the bootstrap table class to any tables
      htmlText = htmlText.replace(/<table>/g, '<table class="table">');
      return new handlebars.SafeString(htmlText);
    },
    and: (...args: any[]) => {
      // Remove the last argument (Handlebars options object)
      return args.slice(0, -1).every(Boolean);
    },
  },
};

const hbs = new ExpressHandlebars(handlebarsConfig);

const socialProviders = registerAuthProviders();

// Custom error handler which returns a JSON description of error
// TODO specify this interface in data models
const errorHandler: ErrorRequestHandler = (
  err: Error & {status?: number},
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: NextFunction
) => {
  // Set the response status code
  const statusCode = err.status || 500;
  res.status(statusCode).json({
    error: {
      message: err.message,
      status: statusCode,
      stack: process.env.NODE_ENV === 'development' ? err.stack : undefined,
    },
  });
};

/**
 * Mount the full API on an already-listening health app. `/up` stays first
 * in the stack so the ALB probe is never wrapped by the rate limiter.
 */
export function attachFullApi(app: express.Express): void {
  if (bugsnagMiddleware) {
    app.use(bugsnagMiddleware.requestHandler);
  }

  if (!IS_TEST && config.rateLimiterEnabled) {
    console.log('Activating rate limiter');
    app.use(RATE_LIMITER);
  } else {
    if (IS_TEST) {
      console.log('Not enabling rate limiting due to being in test mode.');
    } else {
      console.log(
        'Not enabling rate limiting due to it being explicitly disabled.'
      );
    }
  }

  if (!IS_TEST && config.exportRateLimiterEnabled) {
    console.log(
      `Activating export rate limiter (${config.exportRateLimiterPerWindow} req / ${config.exportRateLimiterWindowMs} ms)`
    );
  } else if (!IS_TEST) {
    console.log('Not enabling export rate limiter (explicitly disabled).');
  }

  if (!IS_TEST && config.feedbackRateLimiterEnabled) {
    console.log(
      `Activating feedback rate limiter (${config.feedbackRateLimiterPerWindow} req / ${config.feedbackRateLimiterWindowMs} ms)`
    );
  } else if (!IS_TEST) {
    console.log('Not enabling feedback rate limiter (explicitly disabled).');
  }

  if (config.requestLoggingEnabled) {
    app.use(morgan('combined'));
  } else if (!IS_TEST) {
    console.log('Not enabling morgan request logging (explicitly disabled).');
  }

  // Only parse query parameters into strings, not objects
  app.set('query parser', 'simple');
  app.use(
    cookieSession({
      name: 'session',
      secret: config.cookieSecret,
      // cookie is used for login flow, only short lifetime needed
      // and reduces risk of stale sessions lingering around
      maxAge: 24 * 60 * 60 * 1000, // 1 day
    })
  );

  app.use((request, response, next) => {
    if (request.session && !request.session.regenerate) {
      request.session.regenerate = (cb: any) => {
        if (cb) cb('');
        return request.session;
      };
    }
    if (request.session && !request.session.save) {
      request.session.save = (cb: any) => {
        if (cb) cb('');
        return request.session;
      };
    }
    next();
  });

  // Bound request body sizes (configurable via URLENCODED_BODY_LIMIT /
  // JSON_BODY_LIMIT env vars) to protect against oversized malicious payloads
  app.use(
    express.urlencoded({extended: true, limit: config.urlencodedBodyLimit})
  );
  app.use(express.json({limit: config.jsonBodyLimit}));
  // Restrict browser CORS to the Conductor / Control Centre / app allowlist and
  // allow credentials so the export download-grant cookie can be set.
  app.use(
    cors({
      origin: (origin, callback) => {
        callback(null, isCorsOriginAllowed(origin));
      },
      credentials: true,
    })
  );

  app.use(passport.initialize());

  app.use(flash());

  app.engine('handlebars', hbs.engine);
  app.set('view engine', 'handlebars');

  // Candidate directories for Handlebars views and static files.
  // Handles running via ts-node in src, compiled in build/src, or in Docker containers with varied CWD.
  const candidateViewsDirs = [
    join(__dirname, 'views'),
    join(__dirname, '../views'),
    join(__dirname, '../../views'),
    join(process.cwd(), 'api/views'),
    join(process.cwd(), 'views'),
  ];
  app.set('views', candidateViewsDirs);

  const candidatePublicDirs = [
    join(__dirname, 'public'),
    join(__dirname, '../public'),
    join(__dirname, '../../public'),
    join(process.cwd(), 'api/public'),
    join(process.cwd(), 'public'),
  ];
  candidatePublicDirs.forEach(dir => {
    app.use(express.static(dir));
  });
  app.use('/api/notebooks', notebookApi);
  app.use('/api/map-assets', mapAssetsApi);
  app.use('/api/templates', templatesApi);
  app.use('/api/teams', teamsApi);
  app.use('/api/tombstones', tombstonesApi);
  app.use('/api/users', usersApi);
  // Instance-usage snapshot (overall / teams / people); VIEW_SYSTEM_STATS.
  app.use('/api/admin/stats', adminStatsApi);
  app.use('/api/verify', emailVerifyApi);
  app.use('/api/reset', resetPasswordApi);
  app.use('/api/long-lived-tokens', longLivedApi);
  app.use('/api/invites', invitesApi);
  app.use('/api/feedback', feedbackApi);
  app.use('/api', utilityApi);

  // Swagger-UI Routes
  app.get('/apidoc/swagger-initializer.js', (req, res) =>
    res.send(indexContent)
  );
  app.use('/apidoc/', express.static(pathToSwaggerUi));

  // Process is serving the full API (liveness is GET /up from createHealthApp).
  app.get(READY_PATH, (req, res) => {
    res.status(200).json({ready: true});
  });

  // AUTH
  // ====
  // This adds the views/pages related to auth (/login, /register)
  addAuthPages(app, socialProviders);

  // This adds the endpoints for auth (/auth/local, [/auth/<handler>])
  addAuthRoutes(app, socialProviders);

  // HANDLEBARS ROUTES
  // =================

  /**
   * Home Page (-> /login)
   */
  app.get('/', async (req, res) => {
    if (databaseValidityReport.valid) {
      res.redirect('/login');
    } else {
      res.render('fallback', {
        canReachServer: databaseValidityReport.canReachServer,
        missingDatabases: databaseValidityReport.missingDatabases,
        unreachableDatabases: databaseValidityReport.unreachableDatabases,
        couchdb_url: config.couchdbPublicUrl,
        layout: 'fallback',
      });
    }
  });

  /**
   * POST to /fallback-initialise does initialisation on the databases
   * - this does not have any auth requirement because it should be used
   *   to set up the users database and create the admin user
   *   if databases exist, this is a no-op
   *   Extra guard, if the db report says everything is ok we don't
   *   even call initialiseDatabases, just redirect home
   */
  app.post('/fallback-initialise', async (req, res) => {
    if (!databaseValidityReport.valid) {
      console.log('running initialise');
      await initialiseDbAndKeys({});
      const vv = await verifyCouchDBConnection();
      console.log('updated valid', databaseValidityReport, vv);
    }
    res.redirect('/');
  });

  // Add the bugsnag error middleware (first - prior to other error middleware)
  if (bugsnagEnabled) {
    if (bugsnagMiddleware) {
      app.use(bugsnagMiddleware.errorHandler);
    } else {
      console.error(
        'Bugsnag middleware not applied - express plugin could not be retrieved!'
      );
    }
  }

  // Use custom error handler which intercepts with JSON
  app.use(errorHandler);
}

/** Tests import this already-wired. Production attaches after migrate. */
export const app: express.Express = createHealthApp();
if (process.env.NODE_ENV === 'test') {
  attachFullApi(app);
}
