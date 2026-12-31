import Toybox.Application;
import Toybox.Lang;
import Toybox.Math;
import Toybox.Time;

class NextTrainModel {
    private const LEGACY_STORAGE_KEY = "last_payload";
    private const LAST_POS_KEY = "last_position";
    private const EARTH_RADIUS_KM = 6371.0d;
    const STALE_TTL_SEC = 600;
    const DEFAULT_LINE_COLOR = 0xFF82B4;

    var stops as Array;
    var updatedAt as String;
    var stopIndex as Number;
    var cardIndex as Number;
    var isLoading as Boolean;
    var isCached as Boolean;
    var errorMessage as String?;
    var userSelectedStop as Boolean;
    var fetchedAtSec as Number?;

    private var _lastLat as Double?;
    private var _lastLon as Double?;

    function initialize() {
        stops = [] as Array;
        updatedAt = "";
        stopIndex = 0;
        cardIndex = 0;
        isLoading = true;
        isCached = false;
        errorMessage = null;
        userSelectedStop = false;
        fetchedAtSec = null;
        _lastLat = null;
        _lastLon = null;
        clearLegacyPayloadCache();
        loadLastPosition();
    }

    private function clearLegacyPayloadCache() as Void {
        try {
            Application.Storage.deleteValue(LEGACY_STORAGE_KEY);
        } catch (ex) {
            // Safe ignore if storage entry does not exist.
        }
    }

    function getEndpointUrl() as String {
        return getConfigString("endpointUrl", LocalConfig.ENDPOINT_URL);
    }

    function getAuthToken() as String {
        return getConfigString("authToken", LocalConfig.AUTH_TOKEN);
    }

    function getProfileCode() as String {
        var raw = getConfigString("profileCode", LocalConfig.PROFILE_CODE);
        return trimSpaces(raw).toUpper();
    }

    function getShowOptional() as Boolean {
        try {
            var value = Application.Properties.getValue("showOptional");
            if (value instanceof Boolean) {
                return value;
            }
        } catch (ex) {
            // Properties may be unavailable on sideloaded builds; fall back to LocalConfig.
        }
        return LocalConfig.SHOW_OPTIONAL;
    }

    private function getConfigString(key as String, fallback as String) as String {
        try {
            var value = Application.Properties.getValue(key);
            if (value instanceof String && trimSpaces(value).length() > 0) {
                return trimSpaces(value);
            }
        } catch (ex) {
            // Properties may be unavailable on sideloaded builds; fall back to LocalConfig.
        }
        return fallback;
    }

    private function trimSpaces(raw as String) as String {
        var len = raw.length();
        var start = 0;
        while (start < len) {
            var ch = raw.substring(start, start + 1);
            if (ch != null && (ch.equals(" ") || ch.equals("\t") || ch.equals("\n") || ch.equals("\r"))) {
                start++;
            } else {
                break;
            }
        }
        var end = len;
        while (end > start) {
            var ch = raw.substring(end - 1, end);
            if (ch != null && (ch.equals(" ") || ch.equals("\t") || ch.equals("\n") || ch.equals("\r"))) {
                end--;
            } else {
                break;
            }
        }
        var sliced = raw.substring(start, end);
        return sliced != null ? sliced : "";
    }

    private function loadLastPosition() as Void {
        try {
            var saved = Application.Storage.getValue(LAST_POS_KEY);
            if (saved instanceof Dictionary) {
                var lat = toDoubleOrNull(saved.get("lat"));
                var lon = toDoubleOrNull(saved.get("lon"));
                if (lat != null && lon != null) {
                    _lastLat = lat;
                    _lastLon = lon;
                }
            }
        } catch (ex) {
            // Ignore invalid cached position entries.
        }
    }

    function setPosition(lat as Double, lon as Double, allowReorder as Boolean) as Boolean {
        _lastLat = lat;
        _lastLon = lon;

        try {
            var pos = {
                "lat" => lat,
                "lon" => lon,
            };
            Application.Storage.setValue(LAST_POS_KEY, pos as Application.Storage.ValueType);
        } catch (ex) {
            // Non-fatal if storage write fails.
        }

        if (allowReorder && !userSelectedStop && stops.size() > 1) {
            return sortStopsByDistance();
        }
        return false;
    }

    function saveAndApply(payload as Dictionary) as Boolean {
        if (!applyPayload(payload)) {
            return false;
        }
        fetchedAtSec = Time.now().value();
        isCached = false;
        errorMessage = null;
        return true;
    }

    function clearData() as Void {
        stops = [] as Array;
        updatedAt = "";
        stopIndex = 0;
        cardIndex = 0;
        isCached = false;
        fetchedAtSec = null;
    }

    function getElapsedMinutes() as Number {
        var fetched = fetchedAtSec;
        if (fetched == null) {
            return 0;
        }
        var elapsedSec = Time.now().value() - fetched;
        if (elapsedSec <= 0) {
            return 0;
        }
        return elapsedSec / 60;
    }

    function isDataFresh() as Boolean {
        var fetched = fetchedAtSec;
        if (fetched == null || stops.size() == 0) {
            return false;
        }
        var elapsedSec = Time.now().value() - fetched;
        return elapsedSec >= 0 && elapsedSec <= STALE_TTL_SEC;
    }

    private function applyPayload(payload as Dictionary) as Boolean {
        var rawStops = payload.get("stops");
        if (!(rawStops instanceof Array)) {
            return false;
        }

        stops = rawStops;

        var rawUpdated = payload.get("updated_at");
        if (rawUpdated instanceof String) {
            updatedAt = rawUpdated;
        }

        if (!userSelectedStop && _lastLat != null && _lastLon != null && stops.size() > 1) {
            sortStopsByDistance();
        }

        if (stops.size() == 0) {
            stopIndex = 0;
            cardIndex = 0;
        } else {
            if (stopIndex >= stops.size()) {
                stopIndex = 0;
            }
            clampCardIndex();
        }
        return true;
    }

    private function sortStopsByDistance() as Boolean {
        var lat = _lastLat;
        var lon = _lastLon;
        if (lat == null || lon == null || stops.size() <= 1) {
            return false;
        }

        var count = stops.size();
        var sorted = new Array<Object>[count];
        var distances = new Array<Double>[count];

        for (var i = 0; i < count; i++) {
            var stop = stops[i] as Object;
            sorted[i] = stop;
            distances[i] = computeStopDistance(stop, lat, lon);
        }

        var previousFirstId = getStopId(stops[0] as Object?);

        // Insertion sort keeps default order on equal distances and avoids allocations.
        for (var i = 1; i < count; i++) {
            var currentStop = sorted[i];
            var currentDist = distances[i];
            var j = i - 1;
            while (j >= 0 && distances[j] > currentDist) {
                sorted[j + 1] = sorted[j];
                distances[j + 1] = distances[j];
                j--;
            }
            sorted[j + 1] = currentStop;
            distances[j + 1] = currentDist;
        }

        stops = sorted as Array;
        var newFirstId = getStopId(stops[0] as Object?);
        stopIndex = 0;
        cardIndex = 0;
        return !newFirstId.equals(previousFirstId);
    }

    function getLastLat() as Double? {
        return _lastLat;
    }

    function getLastLon() as Double? {
        return _lastLon;
    }

    private function computeStopDistance(stop as Object?, userLat as Double, userLon as Double) as Double {
        if (!(stop instanceof Dictionary)) {
            return 1.0e9d;
        }
        var stopLat = toDoubleOrNull(stop.get("lat") as Object?);
        var stopLon = toDoubleOrNull(stop.get("lon") as Object?);
        if (stopLat == null || stopLon == null) {
            return 1.0e9d;
        }
        return haversineKm(userLat, userLon, stopLat, stopLon);
    }

    function haversineKm(lat1 as Double, lon1 as Double, lat2 as Double, lon2 as Double) as Double {
        var dLat = Math.toRadians(lat2 - lat1);
        var dLon = Math.toRadians(lon2 - lon1);
        var rLat1 = Math.toRadians(lat1);
        var rLat2 = Math.toRadians(lat2);

        var sinLat = Math.sin(dLat / 2.0d);
        var sinLon = Math.sin(dLon / 2.0d);
        var a = (sinLat * sinLat) + (Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon);
        if (a > 1.0d) {
            a = 1.0d;
        }
        var c = 2.0d * Math.atan2(Math.sqrt(a), Math.sqrt(1.0d - a));
        return EARTH_RADIUS_KM * c;
    }

    private function toDoubleOrNull(raw as Object?) as Double? {
        if (raw instanceof Double) {
            return raw;
        }
        if (raw instanceof Float) {
            return raw.toDouble();
        }
        if (raw instanceof Number) {
            return raw.toDouble();
        }
        return null;
    }

    private function getStopId(stop as Object?) as String {
        if (stop instanceof Dictionary) {
            var id = stop.get("id");
            if (id instanceof String) {
                return id;
            }
        }
        return "";
    }

    private function clampCardIndex() as Void {
        var cards = getCurrentCards();
        if (cards.size() == 0) {
            cardIndex = 0;
        } else if (cardIndex >= cards.size()) {
            cardIndex = 0;
        }
    }

    function hasData() as Boolean {
        return stops.size() > 0;
    }

    function getCurrentStop() as Dictionary? {
        if (stops.size() == 0) {
            return null;
        }
        var stop = stops[stopIndex];
        if (stop instanceof Dictionary) {
            return stop;
        }
        return null;
    }

    function getCurrentCards() as Array {
        var stop = getCurrentStop();
        if (stop == null) {
            return [] as Array;
        }
        var rawCards = stop.get("cards");
        if (rawCards instanceof Array) {
            return rawCards;
        }
        return [] as Array;
    }

    function mapErrorCode(code as Object?, fallback as String) as String {
        if (code instanceof String) {
            if (code.equals("PRIM_RATE_LIMIT")) {
                return "Rate limit PRIM";
            }
            if (code.equals("PRIM_UPSTREAM_ERROR")) {
                return "PRIM error";
            }
        }
        return fallback;
    }

    function getStopErrorMessage(stop as Dictionary) as String? {
        var rawError = stop.get("error");
        if (rawError instanceof Dictionary) {
            var code = rawError.get("code");
            return mapErrorCode(code as Object?, "PRIM error");
        }
        return null;
    }

    function getCurrentCard() as Dictionary? {
        var cards = getCurrentCards();
        if (cards.size() == 0) {
            return null;
        }
        var card = cards[cardIndex];
        if (card instanceof Dictionary) {
            return card;
        }
        return null;
    }

    function nextStop() as Void {
        if (stops.size() <= 1) {
            return;
        }
        userSelectedStop = true;
        stopIndex = (stopIndex + 1) % stops.size();
        cardIndex = 0;
    }

    function prevStop() as Void {
        if (stops.size() <= 1) {
            return;
        }
        userSelectedStop = true;
        stopIndex = (stopIndex - 1 + stops.size()) % stops.size();
        cardIndex = 0;
    }

    function nextCard() as Void {
        var cards = getCurrentCards();
        if (cards.size() <= 1) {
            return;
        }
        cardIndex = (cardIndex + 1) % cards.size();
    }

    function prevCard() as Void {
        var cards = getCurrentCards();
        if (cards.size() <= 1) {
            return;
        }
        cardIndex = (cardIndex - 1 + cards.size()) % cards.size();
    }

    function parseHexColor(raw as Object?) as Number {
        if (!(raw instanceof String)) {
            return DEFAULT_LINE_COLOR;
        }
        var hex = raw;
        if (hex.length() == 7) {
            var prefix = hex.substring(0, 1);
            if (prefix != null && prefix.equals("#")) {
                var sliced = hex.substring(1, 7);
                if (sliced == null) {
                    return DEFAULT_LINE_COLOR;
                }
                hex = sliced;
            }
        }
        if (hex.length() != 6) {
            return DEFAULT_LINE_COLOR;
        }
        var parsed = hex.toNumberWithBase(16);
        if (parsed == null) {
            return DEFAULT_LINE_COLOR;
        }
        return parsed;
    }
}
