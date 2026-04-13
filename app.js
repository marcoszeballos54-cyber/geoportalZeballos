// Configuración de Supabase
const SUPABASE_URL = 'https://ddwmbgzrguhjxohingcm.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRkd21iZ3pyZ3VoanhvaGluZ2NtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMzNjI5MjksImV4cCI6MjA4ODkzODkyOX0.vPy9T2IH1fWPBVqQYXlOvMOzHaGR5cLSoLli-GcfhOI';

// Variables globales
let supabase = null;
let map = null;
let currentHighlight = null;
let layers = {};
let allBarrios = [];
let reportesLayer = null;
let selectedUbicacion = null;
let tempMarker = null;

// Configuración de capas
const LAYERS_CONFIG = [
    { id: 'barrios', name: '🏘️ Barrios', type: 'polygon', color: '#F39C12' },
    { id: 'agua_potable', name: '💧 Agua Potable', type: 'polygon', color: '#5DADE2' },
    { id: 'alcantarillado', name: '🪠 Alcantarillado', type: 'line', color: '#2ECC71' },
    { id: 'salud_wgs84', name: '🏥 Salud', type: 'point', color: '#FF6B6B' },
    { id: 'policia_wgs84', name: '👮 Policía', type: 'point', color: '#3498DB' },
    { id: 'bomberos_wgs84', name: '🚒 Bomberos', type: 'point', color: '#E67E22' }
];

// Iconos para reportes
const REPORT_ICONS = {
    'bache': '🚧', 'alcantarillado': '🪠', 'alumbrado': '💡',
    'basura': '🗑️', 'seguridad': '👮', 'salud': '🏥', 'bomberos': '🚒', 'otros': '📌'
};

// Inicialización
document.addEventListener('DOMContentLoaded', async () => {
    await init();
});

async function init() {
    try {
        showLoading(true);
        
        supabase = supabaseJs.createClient(SUPABASE_URL, SUPABASE_KEY);
        
        // Verificar conexión
        const { error } = await supabase.from('barrios').select('count', { count: 'exact', head: true });
        if (error) throw new Error('Error de conexión: ' + error.message);
        
        console.log('✅ Conectado a Supabase');
        
        initMap();
        await loadBarriosList();
        await loadAllLayers();
        await loadReportes();
        setupEventListeners();
        
        updateOnlineStatus(true);
        
        setTimeout(() => {
            showLoading(false);
            showToast('Geoportal listo', 'success');
        }, 1000);
        
    } catch (error) {
        console.error('Error:', error);
        showLoading(false);
        showToast('Error de conexión: ' + error.message, 'error');
        updateOnlineStatus(false);
    }
}

function initMap() {
    map = L.map('map').setView([-0.1807, -78.4678], 13);
    
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        subdomains: 'abcd',
        maxZoom: 19,
        minZoom: 10
    }).addTo(map);
    
    console.log('✅ Mapa inicializado');
}

async function loadBarriosList() {
    try {
        const { data, error } = await supabase.from('barrios').select('barrio').limit(500);
        if (error) throw error;
        allBarrios = data.map(b => b.barrio).filter(b => b);
        console.log(`✅ ${allBarrios.length} barrios cargados`);
    } catch(e) {
        console.error('Error cargando barrios:', e);
        allBarrios = [];
    }
}

async function loadAllLayers() {
    for (const config of LAYERS_CONFIG) {
        await loadLayer(config);
    }
    renderLayersList();
}

async function loadLayer(config) {
    try {
        const { data, error } = await supabase.from(config.id).select('*').limit(1000);
        
        if (error || !data?.length) {
            layers[config.id] = { layer: null, count: 0, hasData: false };
            return;
        }
        
        const features = [];
        
        for (const row of data) {
            const geom = row.geom;
            if (!geom) continue;
            
            let coords = null, geomType = null;
            
            if (typeof geom === 'object' && geom.type) {
                coords = geom.coordinates;
                geomType = geom.type;
            } else if (typeof geom === 'string') {
                try {
                    const parsed = JSON.parse(geom);
                    if (parsed.type && parsed.coordinates) {
                        coords = parsed.coordinates;
                        geomType = parsed.type;
                    }
                } catch(e) { continue; }
            }
            
            if (!coords || !geomType) continue;
            
            let latlngs = null;
            
            if (geomType === 'Point') {
                latlngs = [coords[1], coords[0]];
            } else if (geomType === 'LineString') {
                latlngs = coords.map(p => [p[1], p[0]]);
            } else if (geomType === 'Polygon') {
                latlngs = coords[0].map(p => [p[1], p[0]]);
            } else if (geomType === 'MultiPolygon') {
                latlngs = coords[0][0].map(p => [p[1], p[0]]);
            }
            
            if (!latlngs?.length) continue;
            features.push({ type: geomType, coords: latlngs, props: row });
        }
        
        if (!features.length) {
            layers[config.id] = { layer: null, count: 0, hasData: false };
            return;
        }
        
        let layer = null;
        
        if (config.type === 'point') {
            const markers = [];
            for (const f of features) {
                if (f.type === 'Point' && f.coords) {
                    const marker = L.circleMarker(f.coords, {
                        radius: 6,
                        fillColor: config.color,
                        color: '#fff',
                        weight: 2,
                        fillOpacity: 0.9
                    });
                    markers.push(marker);
                }
            }
            layer = L.layerGroup(markers);
        } else if (config.type === 'line') {
            const lines = [];
            for (const f of features) {
                if (f.coords?.length) {
                    const line = L.polyline(f.coords, {
                        color: config.color,
                        weight: 2,
                        opacity: 0.7
                    });
                    lines.push(line);
                }
            }
            layer = L.layerGroup(lines);
        } else if (config.type === 'polygon') {
            const polygons = [];
            for (const f of features) {
                if (f.coords?.length) {
                    const polygon = L.polygon(f.coords, {
                        color: config.color,
                        weight: 1.5,
                        fillColor: config.color,
                        fillOpacity: 0.2
                    });
                    polygons.push(polygon);
                }
            }
            layer = L.layerGroup(polygons);
        }
        
        if (layer) {
            layer.addTo(map);
            layers[config.id] = {
                layer,
                count: features.length,
                hasData: true
            };
        }
        
    } catch(e) {
        console.error(`Error cargando capa ${config.id}:`, e);
        layers[config.id] = { layer: null, count: 0, hasData: false };
    }
}

function renderLayersList() {
    const container = document.getElementById('layersList');
    if (!container) return;
    
    container.innerHTML = '';
    
    for (const config of LAYERS_CONFIG) {
        const layerData = layers[config.id];
        const count = layerData?.count || 0;
        const hasData = layerData?.hasData || false;
        
        const div = document.createElement('div');
        div.className = 'layer-item';
        div.innerHTML = `
            <div class="layer-info">
                <div class="layer-color ${config.type === 'line' ? 'line' : config.type === 'polygon' ? 'polygon' : ''}" 
                     style="background:${config.color}"></div>
                <span>${config.name}</span>
                <span class="layer-count">${count.toLocaleString()}</span>
            </div>
            <label class="toggle-switch">
                <input type="checkbox" id="chk_${config.id}" ${hasData ? 'checked' : 'disabled'} onchange="toggleLayer('${config.id}')">
                <span class="toggle-slider"></span>
            </label>
        `;
        container.appendChild(div);
    }
}

window.toggleLayer = (layerId) => {
    const layerData = layers[layerId];
    if (!layerData?.layer || !layerData.hasData) return;
    
    const chk = document.getElementById(`chk_${layerId}`);
    if (chk && chk.checked) {
        layerData.layer.addTo(map);
    } else {
        map.removeLayer(layerData.layer);
    }
};

async function loadReportes() {
    try {
        const { data, error } = await supabase
            .from('reportes_ciudadanos')
            .select('*')
            .eq('estado', 'pendiente')
            .order('fecha_reporte', { ascending: false });
        
        if (error) throw error;
        
        if (reportesLayer) {
            map.removeLayer(reportesLayer);
        }
        
        const markers = [];
        
        for (const reporte of data) {
            if (reporte.lat && reporte.lng) {
                const icono = REPORT_ICONS[reporte.tipo_requerimiento] || '📍';
                const marker = L.marker([reporte.lat, reporte.lng], {
                    icon: L.divIcon({
                        className: 'custom-marker',
                        html: `<div class="custom-marker">${icono}</div>`,
                        iconSize: [30, 30],
                        iconAnchor: [15, 15]
                    })
                });
                
                const fecha = new Date(reporte.fecha_reporte).toLocaleString();
                marker.bindPopup(`
                    <div style="min-width: 200px;">
                        <strong><i class="fas fa-exclamation-triangle"></i> Reporte Ciudadano</strong><br>
                        <strong>Tipo:</strong> ${reporte.tipo_requerimiento}<br>
                        <strong>Descripción:</strong> ${reporte.comentarios.substring(0, 150)}<br>
                        <strong>Reportado por:</strong> ${reporte.es_anonimo ? 'Anónimo' : reporte.nombre}<br>
                        <strong>Fecha:</strong> ${fecha}<br>
                        <strong>Estado:</strong> <span style="color:#e74c3c;">${reporte.estado}</span>
                    </div>
                `);
                
                markers.push(marker);
            }
        }
        
        reportesLayer = L.layerGroup(markers);
        reportesLayer.addTo(map);
        
        const totalSpan = document.querySelector('#totalReportesStat span');
        if (totalSpan) totalSpan.textContent = data.length;
        console.log(`✅ ${data.length} reportes cargados`);
        
    } catch(e) {
        console.error('Error cargando reportes:', e);
    }
}

async function searchBarrios() {
    const term = document.getElementById('searchInput').value.trim();
    const resultsDiv = document.getElementById('resultsContainer');
    const statsDiv = document.getElementById('statsContainer');
    const suggestionsDiv = document.getElementById('suggestions');
    
    if (suggestionsDiv) suggestionsDiv.style.display = 'none';
    
    if (!term) {
        if (resultsDiv) resultsDiv.innerHTML = `<div class="empty-state"><i class="fas fa-draw-polygon"></i><p>Escribe un nombre para buscar</p></div>`;
        if (statsDiv) statsDiv.innerHTML = '';
        return;
    }
    
    if (resultsDiv) resultsDiv.innerHTML = `<div class="empty-state"><div class="loading-spinner" style="width:30px;height:30px;"></div><p>Buscando...</p></div>`;
    
    if (currentHighlight) map.removeLayer(currentHighlight);
    
    try {
        const { data, error } = await supabase
            .from('barrios')
            .select('*')
            .ilike('barrio', `%${term}%`)
            .limit(20);
        
        if (error) throw error;
        
        if (!data || data.length === 0) {
            if (resultsDiv) resultsDiv.innerHTML = `<div class="empty-state"><i class="fas fa-search"></i><p>No se encontraron barrios</p></div>`;
            return;
        }
        
        if (resultsDiv) resultsDiv.innerHTML = '';
        
        for (const barrio of data) {
            const div = document.createElement('div');
            div.className = 'result-item';
            div.onclick = () => selectBarrio(barrio);
            
            div.innerHTML = `
                <div class="result-name"><i class="fas fa-building"></i> ${barrio.barrio}</div>
                <div class="result-stats">
                    <span><i class="fas fa-ruler"></i> Área: ${(barrio.area || 0).toFixed(2)} m²</span>
                </div>
            `;
            if (resultsDiv) resultsDiv.appendChild(div);
        }
        
    } catch(e) {
        if (resultsDiv) resultsDiv.innerHTML = `<div class="empty-state"><i class="fas fa-exclamation-triangle"></i><p>Error: ${e.message}</p></div>`;
    }
}

async function selectBarrio(barrio) {
    const statsDiv = document.getElementById('statsContainer');
    const areaHa = ((barrio.area || 0) / 10000).toFixed(2);
    
    // Obtener estadísticas adicionales
    const [aguaCount, alcantarilladoCount, saludCount, policiaCount, bomberosCount] = await Promise.all([
        supabase.from('agua_potable').select('count', { count: 'exact', head: true }),
        supabase.from('alcantarillado').select('count', { count: 'exact', head: true }),
        supabase.from('salud_wgs84').select('count', { count: 'exact', head: true }),
        supabase.from('policia_wgs84').select('count', { count: 'exact', head: true }),
        supabase.from('bomberos_wgs84').select('count', { count: 'exact', head: true })
    ]);
    
    if (statsDiv) {
        statsDiv.innerHTML = `
            <div class="stats-title"><i class="fas fa-chart-bar"></i> ${barrio.barrio}</div>
            <div class="stats-grid">
                <div class="stat-box highlight"><div class="stat-number">${areaHa}</div><div class="stat-label">Área (ha)</div></div>
                <div class="stat-box"><div class="stat-number">${aguaCount.count || 0}</div><div class="stat-label">💧 Agua Potable</div></div>
                <div class="stat-box"><div class="stat-number">${alcantarilladoCount.count || 0}</div><div class="stat-label">🪠 Alcantarillado</div></div>
                <div class="stat-box"><div class="stat-number">${saludCount.count || 0}</div><div class="stat-label">🏥 Salud</div></div>
                <div class="stat-box"><div class="stat-number">${policiaCount.count || 0}</div><div class="stat-label">👮 Policía</div></div>
                <div class="stat-box"><div class="stat-number">${bomberosCount.count || 0}</div><div class="stat-label">🚒 Bomberos</div></div>
            </div>
        `;
    }
    
    if (currentHighlight) map.removeLayer(currentHighlight);
    
    // Resaltar el barrio en el mapa
    if (barrio.geom) {
        try {
            let geometry = barrio.geom;
            if (typeof geometry === 'string') geometry = JSON.parse(geometry);
            
            let latlngs = null;
            if (geometry.type === 'Polygon') {
                latlngs = geometry.coordinates[0].map(p => [p[1], p[0]]);
            } else if (geometry.type === 'MultiPolygon') {
                latlngs = geometry.coordinates[0][0].map(p => [p[1], p[0]]);
            }
            
            if (latlngs) {
                const highlightLayer = L.polygon(latlngs, {
                    color: '#e74c3c',
                    weight: 3,
                    fillColor: '#e74c3c',
                    fillOpacity: 0.15
                }).addTo(map);
                
                currentHighlight = highlightLayer;
                map.fitBounds(highlightLayer.getBounds(), { padding: [50, 50] });
            }
        } catch(e) {
            console.error('Error al resaltar geometría:', e);
        }
    }
}

function showSuggestions() {
    const text = document.getElementById('searchInput').value.toLowerCase().trim();
    const suggestionsDiv = document.getElementById('suggestions');
    
    if (!text || allBarrios.length === 0 || !suggestionsDiv) {
        if (suggestionsDiv) suggestionsDiv.style.display = 'none';
        return;
    }
    
    const matches = allBarrios.filter(b => b.toLowerCase().includes(text)).slice(0, 8);
    
    if (matches.length === 0) {
        suggestionsDiv.style.display = 'none';
        return;
    }
    
    suggestionsDiv.innerHTML = matches.map(barrio => `
        <div class="suggestion-item" onclick="window.selectSuggestion('${barrio.replace(/'/g, "\\'")}')">
            <i class="fas fa-building"></i> ${barrio}
        </div>
    `).join('');
    
    suggestionsDiv.style.display = 'block';
}

window.selectSuggestion = (text) => {
    const searchInput = document.getElementById('searchInput');
    const suggestionsDiv = document.getElementById('suggestions');
    if (searchInput) searchInput.value = text;
    if (suggestionsDiv) suggestionsDiv.style.display = 'none';
    searchBarrios();
};

function getCurrentLocation() {
    if (!navigator.geolocation) {
        showToast('Tu navegador no soporta geolocalización', 'error');
        return;
    }
    
    showToast('Obteniendo ubicación...', 'info');
    
    navigator.geolocation.getCurrentPosition(
        (position) => {
            const { latitude, longitude } = position.coords;
            selectedUbicacion = { lat: latitude, lng: longitude };
            updateLocationInfo(latitude, longitude);
            showToast('Ubicación obtenida correctamente', 'success');
            
            if (tempMarker) map.removeLayer(tempMarker);
            tempMarker = L.marker([latitude, longitude]).addTo(map);
            map.setView([latitude, longitude], 16);
            
            setTimeout(() => {
                if (tempMarker) map.removeLayer(tempMarker);
            }, 5000);
        },
        (error) => {
            let message = 'Error al obtener ubicación';
            if (error.code === 1) message = 'Permiso denegado. Activa la ubicación';
            if (error.code === 2) message = 'Ubicación no disponible';
            showToast(message, 'error');
        }
    );
}

function activateMapSelection() {
    map.getContainer().style.cursor = 'crosshair';
    
    const onClick = (e) => {
        const { lat, lng } = e.latlng;
        selectedUbicacion = { lat, lng };
        updateLocationInfo(lat, lng);
        showToast('Ubicación seleccionada en el mapa', 'success');
        
        if (tempMarker) map.removeLayer(tempMarker);
        tempMarker = L.marker([lat, lng]).addTo(map);
        
        setTimeout(() => {
            if (tempMarker) map.removeLayer(tempMarker);
        }, 5000);
        
        map.getContainer().style.cursor = '';
        map.off('click', onClick);
    };
    
    map.once('click', onClick);
    showToast('Haz clic en el mapa para seleccionar la ubicación', 'info');
}

function updateLocationInfo(lat, lng) {
    const ubicacionDiv = document.getElementById('ubicacionInfo');
    const coordenadasSpan = document.getElementById('coordenadasTexto');
    if (coordenadasSpan) coordenadasSpan.innerHTML = `<strong>${lat.toFixed(6)}°, ${lng.toFixed(6)}°</strong>`;
    if (ubicacionDiv) ubicacionDiv.style.background = '#e3f2fd';
}

async function submitReporte() {
    const tipoRequerimiento = document.getElementById('tipoRequerimiento').value;
    const nombre = document.getElementById('nombre').value;
    const comentarios = document.getElementById('comentarios').value;
    const esAnonimo = document.getElementById('anonimo').checked;
    
    if (!tipoRequerimiento) {
        showToast('Selecciona un tipo de requerimiento', 'error');
        return;
    }
    
    if (!comentarios.trim()) {
        showToast('Escribe una descripción del problema', 'error');
        return;
    }
    
    if (!selectedUbicacion) {
        showToast('Selecciona una ubicación para el reporte', 'error');
        return;
    }
    
    showToast('Enviando reporte...', 'info');
    
    try {
        const reporteData = {
            tipo_requerimiento: tipoRequerimiento,
            nombre: esAnonimo ? 'Anónimo' : (nombre.trim() || 'Ciudadano'),
            comentarios: comentarios.trim(),
            lat: selectedUbicacion.lat,
            lng: selectedUbicacion.lng,
            es_anonimo: esAnonimo,
            estado: 'pendiente',
            fecha_reporte: new Date().toISOString()
        };
        
        const { error } = await supabase
            .from('reportes_ciudadanos')
            .insert([reporteData]);
        
        if (error) throw error;
        
        showToast('¡Reporte enviado exitosamente!', 'success');
        
        // Resetear formulario
        document.getElementById('reporteForm').reset();
        const ubicacionDiv = document.getElementById('ubicacionInfo');
        const coordenadasSpan = document.getElementById('coordenadasTexto');
        if (coordenadasSpan) coordenadasSpan.innerHTML = 'Ninguna ubicación seleccionada';
        if (ubicacionDiv) ubicacionDiv.style.background = '';
        selectedUbicacion = null;
        
        // Cerrar panel
        const reportPanel = document.getElementById('reportPanel');
        if (reportPanel) reportPanel.classList.remove('open');
        
        // Recargar reportes
        await loadReportes();
        
    } catch (error) {
        console.error('Error:', error);
        showToast('Error al enviar el reporte: ' + error.message, 'error');
    }
}

function setupEventListeners() {
    const searchBtn = document.getElementById('searchBtn');
    const searchInput = document.getElementById('searchInput');
    const sidebarToggle = document.getElementById('sidebarToggle');
    const layersToggle = document.getElementById('layersToggle');
    const reportFab = document.getElementById('reportFab');
    const closeReportPanel = document.getElementById('closeReportPanel');
    const miUbicacionBtn = document.getElementById('miUbicacionBtn');
    const seleccionarMapaBtn = document.getElementById('seleccionarMapaBtn');
    const enviarReporteBtn = document.getElementById('enviarReporteBtn');
    const textarea = document.getElementById('comentarios');
    const charCounter = document.querySelector('.char-counter');
    
    if (searchBtn) searchBtn.addEventListener('click', searchBarrios);
    if (searchInput) {
        searchInput.addEventListener('input', showSuggestions);
        searchInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') searchBarrios();
        });
    }
    
    if (sidebarToggle) {
        sidebarToggle.addEventListener('click', () => {
            document.querySelector('.search-sidebar').classList.toggle('collapsed');
        });
    }
    
    if (layersToggle) {
        layersToggle.addEventListener('click', () => {
            document.querySelector('.layers-sidebar').classList.toggle('collapsed');
        });
    }
    
    if (reportFab) {
        reportFab.addEventListener('click', () => {
            const reportPanel = document.getElementById('reportPanel');
            if (reportPanel) reportPanel.classList.toggle('open');
        });
    }
    
    if (closeReportPanel) {
        closeReportPanel.addEventListener('click', () => {
            const reportPanel = document.getElementById('reportPanel');
            if (reportPanel) reportPanel.classList.remove('open');
        });
    }
    
    if (miUbicacionBtn) miUbicacionBtn.addEventListener('click', getCurrentLocation);
    if (seleccionarMapaBtn) seleccionarMapaBtn.addEventListener('click', activateMapSelection);
    if (enviarReporteBtn) enviarReporteBtn.addEventListener('click', submitReporte);
    
    if (textarea && charCounter) {
        textarea.addEventListener('input', () => {
            charCounter.textContent = `${textarea.value.length}/500`;
        });
    }
    
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-box')) {
            const suggestionsDiv = document.getElementById('suggestions');
            if (suggestionsDiv) suggestionsDiv.style.display = 'none';
        }
    });
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    let icon = 'fa-info-circle';
    if (type === 'success') icon = 'fa-check-circle';
    if (type === 'error') icon = 'fa-exclamation-circle';
    
    toast.innerHTML = `
        <i class="fas ${icon}"></i>
        <span class="toast-message">${message}</span>
    `;
    
    container.appendChild(toast);
    
    setTimeout(() => {
        toast.style.animation = 'slideOutRight 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

function showLoading(show) {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) {
        if (show) {
            overlay.classList.remove('hide');
        } else {
            overlay.classList.add('hide');
        }
    }
}

function updateOnlineStatus(isOnline) {
    const statusDiv = document.getElementById('onlineStatus');
    if (statusDiv) {
        if (isOnline) {
            statusDiv.innerHTML = '<i class="fas fa-circle"></i><span>Conectado</span>';
        } else {
            statusDiv.innerHTML = '<i class="fas fa-circle" style="color:#e74c3c;"></i><span>Sin conexión</span>';
        }
    }
}