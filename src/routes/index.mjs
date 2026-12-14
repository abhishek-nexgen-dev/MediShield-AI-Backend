import { Router } from 'express';
import admissionRoutes from '../api/v1/Admission/Admission.routes.mjs';
import authRoutes from '../api/v1/Auth/Auth.routes.mjs';
import hospitalDashboardRoutes from '../api/v1/Hospital/Hospital.dashboard.routes.mjs';
import hospitalInventoryRoutes from '../api/v1/Hospital/Hospital.inventory.routes.mjs';
import hospitalRoutes from '../api/v1/Hospital/Hospital.routes.mjs';
import patientRoutes from '../api/v1/Patient/Patient.routes.mjs';
import patientPortalRoutes from '../api/v1/PatientPortal/PatientPortal.routes.mjs';
import platformRoutes from '../api/v1/Platform/Platform.routes.mjs';
import statusRoutes from '../api/v1/Status/Status.routes.mjs';
import whatsappRoutes from '../api/v1/WhatsApp/WhatsApp.routes.mjs';

const router = Router();

// Infrastructure health probes
router.use('/health', statusRoutes);

// Versioned API routers
const v1Router = Router();
v1Router.use('/health', statusRoutes);
v1Router.use('/auth', authRoutes);
v1Router.use('/hospital', hospitalRoutes);
v1Router.use('/hospitals', hospitalRoutes);
v1Router.use('/hospital-admin', hospitalDashboardRoutes);
v1Router.use(hospitalInventoryRoutes);
v1Router.use(admissionRoutes);
v1Router.use(patientPortalRoutes);
v1Router.use('/patients', patientRoutes);
v1Router.use('/patients/:patientId/whatsapp', whatsappRoutes);
v1Router.use('/platform', platformRoutes);

const v2Router = Router();

router.use('/api/v1', v1Router);
router.use('/api/v2', v2Router);

export default router;
