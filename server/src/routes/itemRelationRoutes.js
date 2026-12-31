import { Router } from 'express';

// Related Items of one item, by numeric id or UUID: one page of them, the candidates to add, add, and remove.
export const createItemRelationRoutes = ({ itemRelationService }) => {
  const router = Router();

  // ?limit=1..50&offset=0..
  router.get('/api/items/:id/relations', (req, res) => res.json(itemRelationService.list(req.params.id, req.query)));
  // ?search=&limit=1..50&offset=0..
  router.get('/api/items/:id/relation-candidates', (req, res) => res.json(itemRelationService.candidates(req.params.id, req.query)));
  // { item_ids: [id or UUID, …] }, all linked in one transaction or none.
  router.post('/api/items/:id/relations', (req, res) => res.json(itemRelationService.add(req.params.id, req.body)));
  // Edit as JSON: the complete set it exports, and the items a revised document names ({ uuids: [UUID, …] }).
  router.get('/api/items/:id/relation-set', (req, res) => res.json(itemRelationService.set(req.params.id)));
  router.post('/api/items/:id/relation-set/lookup', (req, res) => res.json(itemRelationService.lookup(req.params.id, req.body)));
  router.delete('/api/items/:id/relations/:relatedId', (req, res) => res.json(itemRelationService.remove(req.params.id, req.params.relatedId)));

  return router;
};
