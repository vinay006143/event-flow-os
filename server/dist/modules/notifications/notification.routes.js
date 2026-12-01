import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { getPagination, sendSuccess } from '../../utils/response.js';
import { NotificationLogModel } from './notification.model.js';
import { getManualShareQueueOverview } from './notification.service.js';
const router = Router();
router.get('/manual-shares', authenticate, requireRole('admin'), async (req, res, next) => {
    try {
        const { page, limit, skip } = getPagination(req.query);
        const statusParam = String(req.query.status ?? '');
        const status = statusParam === 'SENT' || statusParam === 'NOT_SENT' ? statusParam : undefined;
        const search = req.query.search ? String(req.query.search) : undefined;
        const overview = await getManualShareQueueOverview({ status, search, skip, limit });
        sendSuccess(res, {
            items: overview.items,
            summary: overview.summary,
        }, {
            meta: { page, limit, total: overview.total, totalPages: Math.ceil(overview.total / limit) },
        });
    }
    catch (err) {
        next(err);
    }
});
router.get('/', authenticate, requireRole('admin'), async (req, res, next) => {
    try {
        const { page, limit, skip } = getPagination(req.query);
        const filter = { channel: 'WHATSAPP' };
        if (req.query.status)
            filter.status = String(req.query.status);
        if (req.query.bookingReference) {
            filter.bookingReference = new RegExp(String(req.query.bookingReference), 'i');
        }
        const [items, total] = await Promise.all([
            NotificationLogModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            NotificationLogModel.countDocuments(filter),
        ]);
        sendSuccess(res, items, {
            meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
        });
    }
    catch (err) {
        next(err);
    }
});
export const notificationRoutes = router;
//# sourceMappingURL=notification.routes.js.map