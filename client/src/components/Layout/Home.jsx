import React, { Suspense, lazy } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../../features/auth/context/AuthContext';
import './Home.css';

// The public landing page is a real-time 3D walk-through ("The Building").
// Lazy-loaded so three.js is only downloaded on this route.
const BuildingLanding = lazy(() => import('../../features/landing/BuildingLanding'));

const Home = () => {
    const { user, loading, hasRole } = useAuth();

    if (loading) return null;

    if (user) {
        if (hasRole(['admin', 'manager', 'director', 'accountant', 'coordinator', 'viewer'])) {
            return <Navigate to="/admin" />;
        }
        if (hasRole(['crew', 'department head'])) {
            return <Navigate to="/crew-dashboard" />;
        }
        if (hasRole('client')) {
            return <Navigate to="/dashboard" />;
        }
        // If user has no valid role, stay on Home page to prevent infinite redirect loops
    }

    return (
        <Suspense fallback={<div style={{ position: 'fixed', inset: 0, background: '#000' }} />}>
            <BuildingLanding />
        </Suspense>
    );
};

export default Home;
