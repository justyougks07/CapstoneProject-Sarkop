export function isCustomerRoute(pathname = '') {
  const clean = String(pathname).replace(/\/+$/, '').toLowerCase()
  return clean === '/customer' || clean === '/display'
}

export function resolveAppView({
  pathname = '/',
  session = null,
  authLoading = false,
}) {
  if (isCustomerRoute(pathname)) {
    return 'customer'
  }
  if (authLoading) {
    return 'auth-loading'
  }
  if (!session) {
    return 'login'
  }
  return 'kds'
}
