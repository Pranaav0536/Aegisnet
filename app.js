// --- 1. CONFIGURATION & STATE ---
const startPosition = [25.7617, -80.1918]; // Miami, FL area as an example starting point

// Maritime Boundary Coordinates (Polygon [Lat, Lng])
const boundaryCoords = [
    [25.8, -80.1],
    [25.8, -80.0],
    [25.7, -80.0],
    [25.7, -80.1],
    [25.8, -80.1] // Closing the loop
];

// --- 2. MAP INITIALIZATION ---
const map = L.map('map').setView(startPosition, 10);

// Load base map tiles from OpenStreetMap
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors'
}).addTo(map);

// --- 3. STATE VARIABLES ---
let trajectoryLayer = null;
let boatMarker = null;
let animationInterval = null;

// Draw Restricted Boundary Polygon


L.polygon(boundaryCoords, {
    color: '#ff0000',
    fillColor: '#ff0000',
    fillOpacity: 0.5,
    weight: 4,
    dashArray: '8,4'
}).addTo(map);
// --- 4. BOAT MARKER GENERATOR ---

// Function to generate the rotated marker custom icon using L.divIcon
function getBoatIcon(heading) {
    // We use a CSS transform to rotate the SVG.
    // Geographical heading (0 is North) matches CSS rotation (0deg is Up/Top).

    // Clean White Boat Silhouette with Black Outline (SVG)
    const svgIcon = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" style="width: 48px; height: 48px; display: block; filter: drop-shadow(0px 3px 6px rgba(0,0,0,0.5)); transform: rotate(${heading}deg); transition: transform 0.3s ease-in-out;">
            <path d="M50 5 L85 85 L50 70 L15 85 Z" fill="#ffffff" stroke="#000000" stroke-width="4" stroke-linejoin="round"/>
        </svg>
    `;

    return L.divIcon({
        className: 'boat-marker-container', // Important class to remove default leaflet shadow and background
        html: svgIcon,
        iconSize: [48, 48],
        iconAnchor: [24, 24] // Keeps the boat centered on the GPS position (half of 48)
    });
}

// --- 5. PREDICTION LOGIC ---

// Constants for converting knots to rough degrees passing by Earth's surface
const KNOT_TO_DEG = 1 / 60;
const toRadians = (deg) => deg * Math.PI / 180;

function calculateTrajectory(lat, lng, windSpeed, windDir, currentSpeed, currentDir, hours = 3) {
    // Leeway speed (effect of wind on hull surface) usually ~3% of wind speed
    const leewaySpeed = windSpeed * 0.03;
    const windPushDir = (windDir + 180) % 360; // Wind blows TO

    // Geographical Compass heading to Math angles (Leaflet expects East:0, North:90)
    const wAngle = toRadians(90 - windPushDir);
    const cAngle = toRadians(90 - currentDir);

    // Degrees movement per hour
    const dxLeeway = leewaySpeed * KNOT_TO_DEG * Math.cos(wAngle);
    const dyLeeway = leewaySpeed * KNOT_TO_DEG * Math.sin(wAngle);

    const dxCurrent = currentSpeed * KNOT_TO_DEG * Math.cos(cAngle);
    const dyCurrent = currentSpeed * KNOT_TO_DEG * Math.sin(cAngle);

    // Combine influence of current and leeway
    const totalDx = dxLeeway + dxCurrent;
    const totalDy = dyLeeway + dyCurrent;

    // Calculate total drift speed in degrees per hour, convert back to knots
    // Speed = sqrt(dx^2 + dy^2) / KNOT_TO_DEG
    const totalSpeedDeg = Math.sqrt(totalDx * totalDx + totalDy * totalDy);
    const driftSpeed = totalSpeedDeg / KNOT_TO_DEG;

    const points = [[lat, lng]];

    for (let i = 1; i <= hours; i++) {
        const latCos = Math.cos(toRadians(lat)); // Adjust for earth's curvature
        const newLat = lat + (totalDy * i);
        const newLng = lng + (totalDx * i) / latCos;
        points.push([newLat, newLng]);
    }

    // Calculate Predicted Drift Heading
    const driftAngleRad = Math.atan2(totalDy, totalDx);
    let driftHeading = 90 - (driftAngleRad * 180 / Math.PI);
    if (driftHeading < 0) driftHeading += 360;

    return { points, driftHeading, driftSpeed, totalDy, totalDx };
}

// --- 6. INTERSECTION & ALERTS ---

function checkBoundaryIntersection(trajPoints, totalDx, totalDy, latCos) {
    // Convert to Turf.js standard ([Lng, Lat])
    const turfLine = turf.lineString(trajPoints.map(p => [p[1], p[0]]));
    const turfBoundaryCoords = boundaryCoords.map(p => [p[1], p[0]]);
    const turfPolygon = turf.polygon([turfBoundaryCoords]);

    const intersects = turf.booleanIntersects(turfLine, turfPolygon);

    // Calculate precise time to boundary if it intersects
    // We can use Turf.js lineIntersect to find the exact point
    let ttb = null;
    let distanceToBoundaryDeg = null;

    if (intersects) {
        const intersectionPoints = turf.lineIntersect(turfLine, turfPolygon);
        if (intersectionPoints.features.length > 0) {
            // Take the first intersection point [Lng, Lat]
            const intPt = intersectionPoints.features[0].geometry.coordinates;

            // Calculate distance in degrees from start position to intersection point
            const dLng = (intPt[0] - startPosition[1]) * latCos;
            const dLat = intPt[1] - startPosition[0];

            distanceToBoundaryDeg = Math.sqrt(dLng * dLng + dLat * dLat);

            // Speed in degrees per hour
            const speedDegPerHour = Math.sqrt(totalDx * totalDx + totalDy * totalDy);

            if (speedDegPerHour > 0) {
                ttb = distanceToBoundaryDeg / speedDegPerHour;
            }
        }
    }

    const alertBox = document.getElementById('alert-box');
    const riskLevelEl = document.getElementById('risk-level');
    const ttbEl = document.getElementById('ttb');

    if (intersects) {
        alertBox.classList.add('visible');
    } else {
        alertBox.classList.remove('visible');
    }

    // Update Intelligence Panel UI
    if (intersects) {
        // High Risk
        riskLevelEl.innerHTML = '<span class="risk-high">HIGH - INTERSECTION IMMINENT</span>';
        if (ttb !== null) {
            // Format time to 1 decimal place
            ttbEl.textContent = ttb.toFixed(1) + ' HR';
        } else {
            ttbEl.textContent = 'UNKNOWN';
        }
    } else {
        // We can define Medium Risk as drifting towards boundary but not intersecting within 3 hours. 
        // For simplicity, if it doesn't intersect in the 3 hr window, it's LOW.
        riskLevelEl.innerHTML = '<span class="risk-low">LOW - CLEAR</span>';
        ttbEl.textContent = '-- HR';
    }

    return { intersects, ttb };
}

// --- 7. ANIMATION LOGIC ---

function startBoatAnimation(driftHeading, totalDx, totalDy, latCos, threatCheck) {
    if (animationInterval) {
        clearInterval(animationInterval);
    }

    // Reset boat to start before beginning new animation journey
    boatMarker.setLatLng(startPosition);
    boatMarker.setIcon(getBoatIcon(driftHeading));

    // Animation constants
    let simulatedHours = 0;
    const updateIntervalMs = 20; // 50fps
    const simDurationMs = 3000; // Complete 3 hours in 3 real seconds
    const hoursPerTick = 3 / (simDurationMs / updateIntervalMs);

    animationInterval = setInterval(() => {
        simulatedHours += hoursPerTick;
        let stopAnimation = false;

        // Condition 1: Reached 3 hours (end of forecast)
        if (simulatedHours >= 3) {
            simulatedHours = 3;
            stopAnimation = true;
        }

        let currentLat, currentLng;

        // Condition 2: Boat reached the restricted boundary
        if (threatCheck.intersects && threatCheck.ttb !== null && simulatedHours >= threatCheck.ttb) {
            // First calculate intersection point (edge of boundary)
            currentLat = startPosition[0] + (totalDy * threatCheck.ttb);
            currentLng = startPosition[1] + (totalDx * threatCheck.ttb) / latCos;

            // Push final update to hit boundary edge
            boatMarker.setLatLng([currentLat, currentLng]);

            // Halt current interval
            clearInterval(animationInterval);
            animationInterval = null;

            // Wait 500ms, then reset to start and recall the animation function
            setTimeout(() => {
                startBoatAnimation(driftHeading, totalDx, totalDy, latCos, threatCheck);
            }, 500);

            return; // Exit this interval tick early
        } else {
            // Standard forward movement before intersection (or no intersection)
            currentLat = startPosition[0] + (totalDy * simulatedHours);
            currentLng = startPosition[1] + (totalDx * simulatedHours) / latCos;
        }

        // Push update to Leaflet marker
        boatMarker.setLatLng([currentLat, currentLng]);

        if (stopAnimation) {
            clearInterval(animationInterval);
            // If it completed the 3 hours without hitting boundary, we can loop it too
            // or just leave it. The prompt implied looping mainly on the boundary hit.
            // Let's loop it on normal completion as well for endless monitoring.
            animationInterval = null;
            setTimeout(() => {
                startBoatAnimation(driftHeading, totalDx, totalDy, latCos, threatCheck);
            }, 500);
        }
    }, updateIntervalMs);
}

// --- 7. EVENT BINDING & UPDATE LOOP ---

function updatePrediction() {
    // Get values from input dashboard
    const windSpeed = parseFloat(document.getElementById('wind-speed').value) || 0;
    const windDir = parseFloat(document.getElementById('wind-dir').value) || 0;
    const currentSpeed = parseFloat(document.getElementById('current-speed').value) || 0;
    const currentDir = parseFloat(document.getElementById('current-dir').value) || 0;

    // Run Model
    const result = calculateTrajectory(
        startPosition[0], startPosition[1],
        windSpeed, windDir,
        currentSpeed, currentDir,
        3
    );

    const trajPoints = result.points;
    const driftHeading = result.driftHeading;
    const driftSpeed = result.driftSpeed;
    const latCos = Math.cos(toRadians(startPosition[0]));

    // Update Drift Speed in UI
    document.getElementById('drift-speed').textContent = driftSpeed.toFixed(1) + ' KTS';

    // 1. Initialize custom rotatable Boat Icon
    if (!boatMarker) {
        boatMarker = L.marker(startPosition, {
            icon: getBoatIcon(driftHeading),
            zIndexOffset: 1000 // Ensure it sits atop the trajectory lines
        }).addTo(map);
        boatMarker.bindPopup('SIMULATED BOAT');
    }

    // 2. Draw trailing / predicted path
    if (trajectoryLayer) {
        map.removeLayer(trajectoryLayer);
    }
    trajectoryLayer = L.polyline(trajPoints, {
        color: '#f97316', // Orange
        dashArray: '8, 8',
        weight: 3,
        opacity: 0.9
    }).addTo(map);

    // 3. Assess Threat
    const threatCheck = checkBoundaryIntersection(trajPoints, result.totalDx, result.totalDy, latCos);

    // 4. Begin smooth animation along trajectory
    startBoatAnimation(driftHeading, result.totalDx, result.totalDy, latCos, threatCheck);
}

// Bind Button
document.getElementById('update-btn').addEventListener('click', updatePrediction);

// Initial call
updatePrediction();

// --- 8. LANDING SCREEN LOGIC ---
document.getElementById('enter-btn').addEventListener('click', function () {
    document.getElementById('landing-screen').style.display = 'none';
});
