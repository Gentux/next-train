import Toybox.Application;
import Toybox.Lang;

class NextTrainModel {
    private const STORAGE_KEY = "last_payload";
    const DEFAULT_LINE_COLOR = 0xFF82B4;

    var stops as Array;
    var updatedAt as String;
    var stopIndex as Number;
    var cardIndex as Number;
    var isLoading as Boolean;
    var isCached as Boolean;
    var errorMessage as String?;

    function initialize() {
        stops = [] as Array;
        updatedAt = "";
        stopIndex = 0;
        cardIndex = 0;
        isLoading = false;
        isCached = false;
        errorMessage = null;
        loadCache();
    }

    function getEndpointUrl() as String {
        return getConfigString("endpointUrl", LocalConfig.ENDPOINT_URL);
    }

    function getAuthToken() as String {
        return getConfigString("authToken", LocalConfig.AUTH_TOKEN);
    }

    private function getConfigString(key as String, fallback as String) as String {
        try {
            var value = Application.Properties.getValue(key);
            if (value instanceof String && value.length() > 0) {
                return value;
            }
        } catch (ex) {
            // Properties may be unavailable on sideloaded builds; fall back to LocalConfig.
        }
        return fallback;
    }

    private function loadCache() as Void {
        try {
            var cached = Application.Storage.getValue(STORAGE_KEY);
            if (cached instanceof Dictionary) {
                if (applyPayload(cached as Dictionary)) {
                    isCached = true;
                }
            }
        } catch (ex) {
            // Ignore unreadable legacy cache entries.
        }
    }

    function saveAndApply(payload as Dictionary) as Boolean {
        if (!applyPayload(payload)) {
            return false;
        }
        isCached = false;
        errorMessage = null;
        try {
            Application.Storage.setValue(STORAGE_KEY, payload as Application.Storage.ValueType);
        } catch (ex) {
            // Non-fatal if storage write fails.
        }
        return true;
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
        stopIndex = (stopIndex + 1) % stops.size();
        cardIndex = 0;
    }

    function prevStop() as Void {
        if (stops.size() <= 1) {
            return;
        }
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
