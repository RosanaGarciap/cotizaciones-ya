export function logoutUser(req, res, next) {
  if (!req.session) {
    res.clearCookie('connect.sid');
    return res.redirect('/login');
  }

  req.session.destroy((err) => {
    if (err) {
      return next(err);
    }
    res.clearCookie('connect.sid');
    return res.redirect('/login');
  });
}