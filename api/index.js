// Función serverless de Vercel: todas las rutas /api/* llegan acá (ver vercel.json).
import { handleApi } from '../lib/core.js';

export default function handler(req, res) {
  const p = new URL(req.url, 'http://x').searchParams.get('path') || '';
  return handleApi(req, res, `/api/${p}`);
}
