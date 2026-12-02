import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { SectionKey } from './auth.types';
import { NAV_ITEMS } from '../shared/wedding-utils';

/** Returns the first route accessible to the current account, or `/aucun-acces` if none match. */
export function firstAllowedRoute(auth: Pick<AuthService, 'can' | 'isOrganizer'>): string {
  const allowed = NAV_ITEMS.find(item => auth.can(item.section));
  if (allowed) return allowed.path;
  if (auth.isOrganizer()) return '/administration';
  return '/aucun-acces';
}

export const authGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.initialize();
  return auth.authenticated()
    ? true
    : router.createUrlTree(['/connexion'], { queryParams: { returnUrl: state.url } });
};

export const permissionGuard: CanActivateFn = async route => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.initialize();
  const section = route.data['section'] as SectionKey;
  if (auth.can(section)) return true;
  return router.createUrlTree([firstAllowedRoute(auth)]);
};

export const organizerGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.initialize();
  return auth.isOrganizer() ? true : router.createUrlTree([firstAllowedRoute(auth)]);
};
