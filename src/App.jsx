import KdsPage from './pages/KdsPage.jsx'
import CustomerDisplayPage from './pages/CustomerDisplayPage.jsx'
import './styles/kds.css'

function isCustomerRoute(pathname) {
  const clean = pathname.replace(/\/+$/, '').toLowerCase()
  return clean === '/customer' || clean === '/display'
}

export default function App() {
  if (isCustomerRoute(window.location.pathname)) {
    return <CustomerDisplayPage />
  }
  return <KdsPage />
}
