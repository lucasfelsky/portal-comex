import { NavLink } from 'react-router-dom'
import Icon from '../../components/Icon'
import './controle.css'

// Submenu "Controle" sob "Chegadas" na sidebar (só admin; montado por AppLayout no lugar do item Chegadas).
// O pai continua sendo o NavLink de /processos (mesmas classes e ícones do item comum, via `children`) e ganha o
// chevron e `aria-expanded`. O submenu abre quando a rota está no grupo Chegadas e, fechado, fica com
// `aria-hidden` e `inert` (assim não aparece como link nem recebe foco). O sublink usa a classe PRÓPRIA
// `ctl-nav__sublink`: nunca `nav__link` (os testes da sidebar contam `.nav__link`). Na C5 entram "Prazos" e "Lavações"; na C8, "Análises" (entre as duas).
const SUBMENU_ID = 'sub-chegadas'

function isChegadasGroupPath(pathname) {
  return (
    pathname === '/processos' ||
    pathname.startsWith('/processos/') ||
    pathname === '/controle' ||
    pathname.startsWith('/controle/') ||
    pathname === '/prazos' ||
    pathname === '/analises' ||
    pathname === '/lavacoes'
  )
}

export default function ChegadasNavGroup({ to, index, pathname, tipProps = {}, children }) {
  const open = isChegadasGroupPath(pathname)
  const onControl =
    pathname === '/controle' || pathname.startsWith('/controle/') || pathname === '/prazos' || pathname === '/analises' || pathname === '/lavacoes'

  return (
    <>
      <NavLink
        to={to}
        className={({ isActive }) =>
          `nav__link ctl-nav__parent${isActive ? ' nav__link--active' : ''}${onControl ? ' ctl-nav__ancestor' : ''}`
        }
        style={{ '--k': index }}
        aria-expanded={open}
        aria-controls={SUBMENU_ID}
        {...tipProps}
      >
        {children}
        <Icon name="chevron-down" size={16} className="ctl-nav__chev" />
      </NavLink>
      <div
        id={SUBMENU_ID}
        role="group"
        aria-label="Chegadas"
        className={`ctl-nav-sub${open ? ' ctl-nav-sub--open' : ''}`}
        aria-hidden={open ? undefined : 'true'}
        inert={open ? undefined : ''}
      >
        <div className="ctl-nav-sub__in">
          <NavLink
            to="/controle"
            className={({ isActive }) => `ctl-nav__sublink${isActive ? ' ctl-nav__sublink--active' : ''}`}
            tabIndex={open ? undefined : -1}
          >
            <Icon name="ledger" size={18} />
            <span>Controle</span>
            <span className="ctl-nav__new">Novo</span>
          </NavLink>
          <NavLink
            to="/prazos"
            className={({ isActive }) => `ctl-nav__sublink${isActive ? ' ctl-nav__sublink--active' : ''}`}
            tabIndex={open ? undefined : -1}
          >
            <Icon name="clock" size={18} />
            <span>Prazos</span>
          </NavLink>
          <NavLink
            to="/analises"
            className={({ isActive }) => `ctl-nav__sublink${isActive ? ' ctl-nav__sublink--active' : ''}`}
            tabIndex={open ? undefined : -1}
          >
            <Icon name="chart" size={18} />
            <span>Análises</span>
          </NavLink>
          <NavLink
            to="/lavacoes"
            className={({ isActive }) => `ctl-nav__sublink${isActive ? ' ctl-nav__sublink--active' : ''}`}
            tabIndex={open ? undefined : -1}
          >
            <Icon name="drop" size={18} />
            <span>Lavações</span>
          </NavLink>
        </div>
      </div>
    </>
  )
}
