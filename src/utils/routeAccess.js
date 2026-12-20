const CUSTOMER_ROUTE_PATTERN = /^\/(customer|display)(?:\/([^/]+))?$/i

function matchCustomerRoute(pathname = '') {
  const clean = String(pathname).replace(/\/+$/, '')
  return CUSTOMER_ROUTE_PATTERN.exec(clean)
}

// /customer, /display, atau dengan store id: /customer/{storeId}
export function isCustomerRoute(pathname = '') {
  return Boolean(matchCustomerRoute(pathname))
}

export function getCustomerStoreId(pathname = '') {
  const match = matchCustomerRoute(pathname)
  if (!match || !match[2]) return null
  try {
    return decodeURIComponent(match[2]).trim() || null
  } catch {
    return null
  }
}

export function buildCustomerUrl({ origin = '', storeId, table = '' } = {}) {
  const base = String(origin || '').replace(/\/+$/, '')
  const path = storeId
    ? `/customer/${encodeURIComponent(storeId)}`
    : '/customer'
  const cleanTable = String(table || '').trim()
  const query = cleanTable ? `?meja=${encodeURIComponent(cleanTable)}` : ''
  return `${base}${path}${query}`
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
