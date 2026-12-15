// SPDX-License-Identifier: Apache-2.0

/*
 * Filename: templates.ts
 * Description:
 *   This module contains the template CRUD API routes at /api/templates
 */

import {
  Action,
  addTemplateRole,
  effectiveRolesForTemplate,
  GetListTemplatesQuerySchema,
  GetListTemplatesResponse,
  GetTemplateByIdResponse,
  GetTemplateSurveyReferencesResponse,
  PostCreateTemplateInput,
  PostCreateTemplateInputSchema,
  PostCreateTemplateResponse,
  PutChangeTemplateTeamInputSchema,
  PutTemplateSetVisibilityInputSchema,
  PutUpdateTemplateInputSchema,
  PutUpdateTemplateResponse,
  PutUpdateTemplateUiSpecificationInputSchema,
  Role,
  resolveListLimit,
  resolveListStartKey,
  userCanReadTemplateWithOwnership,
} from '@faims3/data-model';
import express, {Response} from 'express';
import {z} from 'zod';
import validate from '../middleware/validate';
import {resolveListSearch} from './listSearch';
import {getProjectIdsReferencingTemplate} from '../couchdb/notebooks';
import {
  archiveTemplate,
  changeTemplateTeam,
  createTemplate,
  deleteExistingTemplate,
  getTemplate,
  getTemplatesPage,
  restoreTemplateFromArchive,
  setTemplateVisibility,
  updateExistingTemplate,
  updateTemplateUiSpecification,
  withOwnedByTeamDisplayName,
  withOwnedByTeamDisplayNames,
} from '../couchdb/templates';
import * as Exceptions from '../exceptions';
import {
  isAllowedToMiddleware,
  requireAuthenticationAPI,
  userCanDo,
  userCanDoAsync,
} from '../middleware';

import {saveExpressUser} from '../couchdb/users';
import patch from '../utils/patchExpressAsync';

// This must occur before express api is used
patch();

export const api: express.Router = express.Router();

/**
 * GET list templates — lightweight summaries from a CouchDB view (no
 * ui-specification). Use GET /api/templates/:id for full detail.
 *
 * Cursor pagination (`limit`, `startKey`, `nextStartKey`) matches record
 * listing. Pages are newest-`updatedAt` first. Omitting `limit` defaults to
 * 50; there is no unbounded dump.
 *
 * `q` searches non-archived templates by name (within `teamId` when given)
 * and pages in word order.
 */
api.get(
  '/',
  requireAuthenticationAPI,
  isAllowedToMiddleware({action: Action.LIST_TEMPLATES}),
  validate({
    query: GetListTemplatesQuerySchema,
  }),
  async (req, res: Response<GetListTemplatesResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }

    const includeArchived = req.query.includeArchived === 'true';
    const limit = resolveListLimit(req.query.limit);
    const startKey = resolveListStartKey(req.query.startKey);
    const visibility = req.query.visibility;

    const page = await getTemplatesPage({
      teamId: req.query.teamId,
      includeArchived,
      search: resolveListSearch(req.query.q, {
        unavailable: includeArchived
          ? 'q cannot be combined with includeArchived=true.'
          : undefined,
      }),
      limit,
      startKey,
      visibility,
      canRead: template =>
        userCanReadTemplateWithOwnership({
          user: req.user!,
          template,
        }),
    });

    const namedTemplates = await withOwnedByTeamDisplayNames(page.templates);
    res.json({
      templates: namedTemplates.map(template => ({
        ...template,
        effectiveRoles: effectiveRolesForTemplate({
          user: req.user!,
          templateId: template._id,
          ownedByTeamId: template.ownedByTeamId,
        }),
      })),
      ...(page.nextStartKey !== undefined
        ? {nextStartKey: page.nextStartKey}
        : {}),
    });
  }
);

/**
 * GET count of surveys (projects) that still reference this template id.
 */
api.get(
  '/:id/references',
  requireAuthenticationAPI,
  validate({
    params: z.object({id: z.string()}),
  }),
  async (req, res: Response<GetTemplateSurveyReferencesResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    const template = await getTemplate(req.params.id);
    if (
      !userCanReadTemplateWithOwnership({
        user: req.user,
        template,
      })
    ) {
      throw new Exceptions.UnauthorizedException(
        'You are not authorized to perform this action.'
      );
    }
    const ids = await getProjectIdsReferencingTemplate(req.params.id);
    res.json({count: ids.length});
  }
);

/**
 * GET template by id
 * Gets a specific template by ID from the templates DB.
 */
api.get(
  '/:id',
  requireAuthenticationAPI,
  validate({
    params: z.object({id: z.string()}),
  }),
  async (req, res: Response<GetTemplateByIdResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    const template = await getTemplate(req.params.id);
    if (
      !userCanReadTemplateWithOwnership({
        user: req.user,
        template,
      })
    ) {
      throw new Exceptions.UnauthorizedException(
        'You are not authorized to perform this action.'
      );
    }
    const named = await withOwnedByTeamDisplayName(template);
    res.json({
      ...named,
      effectiveRoles: effectiveRolesForTemplate({
        user: req.user,
        templateId: template._id,
        ownedByTeamId: template.ownedByTeamId,
      }),
    });
  }
);

/**
 * POST create new template
 *
 * Creates a new template. The payload is validated by Zod before reaching this
 * function. Expects a document as the response JSON.
 *
 * Permissions respect team context.
 */
api.post(
  '/',
  requireAuthenticationAPI,
  validate({
    body: PostCreateTemplateInputSchema,
  }),
  isAllowedToMiddleware({
    getAction(req) {
      const body = req.body as PostCreateTemplateInput;
      if (body.teamId) {
        return Action.CREATE_TEMPLATE_IN_TEAM;
      } else {
        return Action.CREATE_TEMPLATE;
      }
    },
    getResourceId(req) {
      const body = req.body as PostCreateTemplateInput;
      if (body.teamId) {
        // If creating a template in a team, the resource ID is the team!
        return body.teamId;
      } else {
        // If creating a template globally - there is no resource ID!
        return undefined;
      }
    },
  }),
  async (req, res: Response<PostCreateTemplateResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }

    const body = req.body as PostCreateTemplateInput;
    if (
      body.isPublic === true &&
      !userCanDo({
        user: req.user,
        action: Action.CREATE_PUBLIC_TEMPLATE,
      })
    ) {
      throw new Exceptions.UnauthorizedException(
        'You are not authorized to create a public template.'
      );
    }

    // Now we can create the new template and return it
    const newTemplate = await createTemplate({
      payload: body,
      createdBy: req.user.user_id,
    });

    // Make the creator the admin
    addTemplateRole({
      user: req.user,
      role: Role.TEMPLATE_ADMIN,
      templateId: newTemplate._id,
    });
    await saveExpressUser(req.user);

    res.json(newTemplate);
  }
);

/**
 * PUT set public/private visibility only.
 */
api.put(
  '/:id/visibility',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.CHANGE_TEMPLATE_VISIBILITY,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PutTemplateSetVisibilityInputSchema,
  }),
  async (req, res: Response<PutUpdateTemplateResponse>) => {
    const updated = await setTemplateVisibility(
      req.params.id,
      req.body.isPublic
    );
    res.json(updated);
  }
);

/**
 * PUT change template owning team.
 *
 * Omitting `teamId` removes ownership and requires
 * `REMOVE_TEMPLATE_FROM_TEAM` on the template. Reassigning to a team requires
 * `CHANGE_TEMPLATE_TEAM`.
 */
api.put(
  '/:id/team',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.CHANGE_TEMPLATE_TEAM,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PutChangeTemplateTeamInputSchema,
  }),
  async (req, res: Response<PutUpdateTemplateResponse>) => {
    if (!req.user) {
      throw new Exceptions.UnauthorizedException();
    }
    if (
      !req.body.teamId &&
      !(await userCanDoAsync({
        user: req.user,
        action: Action.REMOVE_TEMPLATE_FROM_TEAM,
        resourceId: req.params.id,
      }))
    ) {
      throw new Exceptions.UnauthorizedException(
        'You are not authorized to remove team ownership from this template.'
      );
    }
    const updatedTemplate = await changeTemplateTeam(req.params.id, req.body);
    res.json(await withOwnedByTeamDisplayName(updatedTemplate));
  }
);

/**
 * PUT update existing template — merge inconsequential root fields only.
 */
api.put(
  '/:id',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.UPDATE_TEMPLATE_DETAILS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PutUpdateTemplateInputSchema,
  }),
  async (req, res: Response<PutUpdateTemplateResponse>) => {
    const templateId = req.params.id;
    const updatedTemplate = await updateExistingTemplate(templateId, req.body);
    res.json(await withOwnedByTeamDisplayName(updatedTemplate));
  }
);

/**
 * PUT replace template uiSpecification (designer / full JSON export).
 */
api.put(
  '/:id/uiSpecification',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.UPDATE_TEMPLATE_DETAILS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: PutUpdateTemplateUiSpecificationInputSchema,
  }),
  async (req, res: Response<PutUpdateTemplateResponse>) => {
    const updatedTemplate = await updateTemplateUiSpecification(
      req.params.id,
      req.body,
      {ifMatchHeader: req.get('If-Match') ?? undefined}
    );
    res.json(await withOwnedByTeamDisplayName(updatedTemplate));
  }
);

/**
 * POST delete existing template
 * Deletes latest revision of an existing template. Requires
 * {@link Action.DELETE_TEMPLATE} on the template; the template must already
 * be archived.
 */
api.post(
  '/:id/delete',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.DELETE_TEMPLATE,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
  }),
  async (req, res: Response<PutUpdateTemplateResponse>) => {
    // pull out template Id
    const templateId = req.params.id;

    // Now delete the existing document
    await deleteExistingTemplate(templateId);

    // Indicate successful deletion and send
    res.sendStatus(200);
  }
);

// Archive a template
api.put(
  '/:id/archive',
  requireAuthenticationAPI,
  isAllowedToMiddleware({
    action: Action.CHANGE_TEMPLATE_STATUS,
    getResourceId(req) {
      return req.params.id;
    },
  }),
  validate({
    params: z.object({id: z.string()}),
    body: z.object({archive: z.boolean()}),
  }),
  async ({params: {id}, body: {archive}}, res: Response) => {
    if (archive) {
      await archiveTemplate(id, true);
    } else {
      await restoreTemplateFromArchive(id);
    }
    res.sendStatus(200);
  }
);
