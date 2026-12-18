import { Router } from 'express';
import { httpError } from '../httpError.js';
import { BATCH_REQUEST_FIELD } from '../../../shared/batchPhotos.js';

export const createItemRoutes = ({ itemService, hierarchyService, bulkReplaceService, itemTransferService, itemLifecycleService, reportService, batchItemUpload }) => {
  const router = Router();

  router.get('/api/items', (req, res) => res.json(itemService.list(req.query)));
  // Registered before /api/items/:id so the literal paths are not read as item identifiers.
  router.get('/api/items/columns', (req, res) => res.json(itemService.columns()));
  // The legacy flat list of every node, kept for existing callers; the Hierarchy page reads the paged routes below.
  router.get('/api/items/hierarchy', (req, res) => res.json(itemService.hierarchy(req.query)));
  // The shared browsing API: group summaries, one page of a node's children, and a search with paths.
  router.get('/api/items/hierarchy/groups', (req, res) => res.json(hierarchyService.groups(req.query)));
  router.get('/api/items/hierarchy/children', (req, res) => res.json(hierarchyService.children(req.query)));
  router.get('/api/items/hierarchy/branches', (req, res) => res.json(hierarchyService.branches(req.query)));
  router.get('/api/items/hierarchy/search', (req, res) => res.json(hierarchyService.search(req.query)));
  router.get('/api/items/parent-candidates', (req, res) => res.json(itemService.parentCandidates(req.query)));
  router.get('/api/items/transferred-to-suggestions', (req, res) => res.json(itemService.transferredToSuggestions(req.query)));
  router.get('/api/items/location-suggestions', (req, res) => res.json(itemService.locationSuggestions(req.query)));
  router.get('/api/items/bulk-replace/fields', (req, res) => res.json(bulkReplaceService.fields()));
  // `type` is core or custom; `id` is then a core column key or a custom field id.
  router.get('/api/items/bulk-replace/values/:type/:id', (req, res) => {
    const { type, id } = req.params;
    res.json(bulkReplaceService.values(type === 'core' ? { type, key: id } : { type, fieldId: id }, req.query));
  });
  router.get('/api/items/:id', (req, res) => res.json(itemService.get(req.params.id)));
  // ?type=all|location|transfer|lifecycle&limit=1..50&cursor=<last event id of the previous page>
  router.get('/api/items/:id/history', (req, res) => res.json(itemService.activity(req.params.id, req.query)));
  // A temporary loan starts here and ends with the return of exactly that loan.
  router.post('/api/items/:id/transfers', (req, res) => res.status(201).json(itemTransferService.start(req.params.id, req.body)));
  router.post('/api/items/:id/transfers/:transferId/return', (req, res) => {
    res.json(itemTransferService.markReturned(req.params.id, req.params.transferId, req.body));
  });
  // A POST because a print job can name hundreds of UUIDs, more than a query string should carry.
  router.post('/api/items/labels', (req, res) => res.json(itemService.labels(req.body)));
  // Reports only read; POST carries the structured query and options. See docs/features/item-reports.md.
  router.post('/api/items/report/fields', (req, res) => res.json(reportService.fieldsFor(req.body)));
  router.post('/api/items/report', (req, res) => res.json(reportService.generate(req.body)));
  /*
    One atomic create for a whole reviewed import document; the browser never sends N separate creates.
    A JSON body is { categoryId, document }. A multipart body carries the same object, plus the photo
    manifest, as the JSON text of its `request` field, and each photo as a file part named by its key.
  */
  router.post('/api/items/batch', batchItemUpload, async (req, res) => {
    if (!Array.isArray(req.files)) return res.status(201).json(itemService.createBatch(req.body));
    let body;
    try {
      body = JSON.parse(req.body?.[BATCH_REQUEST_FIELD]);
    } catch {
      throw httpError(400, 'BATCH_REQUEST_INVALID');
    }
    res.status(201).json(await itemService.createBatchWithPhotos(body, req.files));
  });
  // Preview never writes; the replacement itself finds its matches again when it runs.
  router.post('/api/items/bulk-replace/preview', (req, res) => res.json(bulkReplaceService.preview(req.body)));
  router.post('/api/items/bulk-replace', (req, res) => res.json(bulkReplaceService.apply(req.body)));
  // The bulk move takes the whole selection in the body; its preview is a POST for the same reason.
  router.post('/api/items/bulk-parent/preview', (req, res) => res.json(itemService.bulkMovePreview(req.body)));
  router.patch('/api/items/bulk-parent', (req, res) => res.json(itemService.bulkMove(req.body)));
  router.post('/api/items', (req, res) => res.status(201).json(itemService.create(req.body)));
  router.put('/api/items/:id', (req, res) => res.json(itemService.update(req.params.id, req.body)));
  // Retire or restore an item together with everything stored in it; never a deletion.
  router.patch('/api/items/:id/lifecycle', (req, res) => res.json(itemLifecycleService.change(req.params.id, req.body)));
  router.delete('/api/items/:id', (req, res) => {
    itemService.remove(req.params.id);
    res.status(204).end();
  });

  return router;
};
