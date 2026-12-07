import app from './app.js';

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`[Cotizaciones Ya!] Server listening on port ${PORT}`);
});