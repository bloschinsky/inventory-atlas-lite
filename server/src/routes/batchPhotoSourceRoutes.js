import { Router } from 'express';

/*
  The image source resolver of Batch Add from JSON: { url } in, the verified image bytes out. It
  never writes; the photo is stored only when the reviewed batch is created through /api/items/batch.
*/
export const createBatchPhotoSourceRoutes = ({ batchPhotoSourceService }) => {
  const router = Router();

  router.post('/api/items/batch/photo-source', async (req, res) => {
    const image = await batchPhotoSourceService.resolve(req.body);
    // Served as a download of a checked image type, never as a page the browser could render.
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment' });
    res.type(image.type).send(image.data);
  });

  return router;
};
