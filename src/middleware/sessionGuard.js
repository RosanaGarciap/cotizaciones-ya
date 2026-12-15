/**
 * Middleware global de protección de sesión.
 * Impide acceder a rutas privadas sin una sesión iniciada,
 * permitiendo únicamente rutas públicas y recursos estáticos.
 */
const PUBLIC_PATHS = new Set([
  '/',
  '/login',
  '/register',
  '/registro',
  '/logout',
  '/health'
]);

const PUBLIC_PREFIXES = [
  '/css/',
  '/js/',
  '/img/',
  '/images/',
  '/assets/',
  '/public/',
  '/fonts/',
  '/favicon'
];

export function sessionGuard(req, res, next) {
  const currentPath = req.path || '/';

  // 1. Permitir rutas públicas explícitas
  if (PUBLIC_PATHS.has(currentPath)) {
    return next();
  }

  // 2. Permitir archivos estáticos
  const isStaticAsset = PUBLIC_PREFIXES.some((prefix) =>
    currentPath.startsWith(prefix)
  );
  if (isStaticAsset) {
    return next();
  }

  // 3. Verificar sesión activa
  if (!req.session || !req.session.user) {
    // Si la petición espera JSON (API/fetch), responder con 401
    const acceptsJson =
      req.xhr ||
      (req.headers.accept && req.headers.accept.includes('application/json'));

    if (acceptsJson) {
      return res.status(401).json({
        ok: false,
        message: 'Debes iniciar sesión para acceder a este recurso.'
      });
    }

    return res.redirect('/login');
  }

  // 4. Exponer el usuario a las vistas EJS si se necesita
  res.locals.user = req.session.user;

  return next();
}

export default sessionGuard;