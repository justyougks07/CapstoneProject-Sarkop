export function isCustomerRoute(pathname = '') {
  const clean = String(pathname).replace(/\/+$/, '').toLowerCase()
  return clean === '/customer' || clean === '/display'
}

export function isKdsRoute(pathname = '') {
  const clean = String(pathname).replace(/\/+$/, '').toLowerCase()
  return clean === '/kds'
}

export function isDashboardRoute(pathname = '') {
  const clean = String(pathname).replace(/\/+$/, '').toLowerCase()
  return clean === '/dashboard'
}

export function isPortalRoute(pathname = '') {
  const clean = String(pathname).replace(/\/+$/, '').toLowerCase()
  return clean === '' || clean === '/' || clean === '/portal'
}

export function resolveAppView({
  pathname = '/',
  session = null,
  authLoading = false,
}) {
  if (isPortalRoute(pathname)) {
    return 'portal'
  }
  if (isDashboardRoute(pathname)) {
    return 'dashboard'
  }
  if (authLoading) {
    return 'auth-loading'
  }
  // Customer Display terbuka tanpa login (role anon, hanya baca)
  if (isCustomerRoute(pathname)) {
    return 'customer'
  }
  if (!session) {
    return 'login'
  }
  if (isKdsRoute(pathname)) {
    return 'kds'
  }
  return 'portal'
}
