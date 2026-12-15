// SPDX-License-Identifier: Apache-2.0
import type {User} from '@/context/auth-provider';
import {
  Action,
  resourceCanDo,
  type ExistingMapAsset,
  type Role,
} from '@faims3/data-model';

type MapAssetWithEffectiveRoles = ExistingMapAsset & {
  effectiveRoles?: Role[];
};

function authorizeMapAsset(
  user: User,
  asset: MapAssetWithEffectiveRoles,
  action: Action
): boolean {
  if (!user.decodedToken || !user.decodedToken.username) {
    return false;
  }
  return resourceCanDo({
    effectiveRoles: asset.effectiveRoles,
    action,
  });
}

/** Rename: creator, team manager+, or super user. */
export function canUpdateMapAssetDetails(
  user: User,
  asset: MapAssetWithEffectiveRoles
): boolean {
  return authorizeMapAsset(user, asset, Action.UPDATE_MAP_ASSET_DETAILS);
}

/** Delete: creator, team admin+, or super user. */
export function canDeleteMapAsset(
  user: User,
  asset: MapAssetWithEffectiveRoles
): boolean {
  return authorizeMapAsset(user, asset, Action.DELETE_MAP_ASSET);
}

/** Replace the file: creator, team manager+, or super user. */
export function canReplaceMapAsset(
  user: User,
  asset: MapAssetWithEffectiveRoles
): boolean {
  return authorizeMapAsset(user, asset, Action.UPDATE_MAP_ASSET_FILES);
}

/** True when any library mutate action should be shown for this layer. */
export function canMutateMapAsset(
  user: User,
  asset: MapAssetWithEffectiveRoles
): boolean {
  return (
    canUpdateMapAssetDetails(user, asset) ||
    canReplaceMapAsset(user, asset) ||
    canDeleteMapAsset(user, asset)
  );
}
