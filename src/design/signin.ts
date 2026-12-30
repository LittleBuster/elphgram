import icon from '../../assets/icon.ico'

// Keep authentication, validation and any second factor entirely in Nova's own form.
export function installSignin(changeServer: () => void, loginReady: () => void) {
  function mount() {
    const form = document.querySelector('.login-block__form-wrapper form') ?? document.querySelector('form')
    if (!form || document.querySelector('.elphgram-signin')) return

    const heading = document.createElement('div')
    heading.className = 'elphgram-signin'
    const brand = document.createElement('strong')
    const logo = document.createElement('img')
    logo.alt = ''
    logo.src = icon
    logo.addEventListener('error', () => logo.remove(), { once: true })
    brand.append(logo, 'Elphgram Nova')

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'elphgram-server'
    button.title = 'Сменить сервер'
    const address = document.createElement('span')
    address.textContent = location.origin
    const action = document.createElement('span')
    action.textContent = 'Изменить'
    button.append(address, action)
    button.addEventListener('click', event => {
      if (event.isTrusted) changeServer()
    })
    heading.append(brand, button)
    form.before(heading)
    if (form.matches('.login-block__form')) loginReady()
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true })
  } else mount()
}
