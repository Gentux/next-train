import Toybox.Application;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.Position;
import Toybox.Timer;
import Toybox.WatchUi;

class NextTrainApp extends Application.AppBase {
    private const REFETCH_DISTANCE_KM = 1.0d;
    private const STALE_TICK_MS = 60000;

    private var _model as NextTrainModel;
    private var _hasFetched as Boolean;
    private var _isFetching as Boolean;
    private var _fetchedLat as Double?;
    private var _fetchedLon as Double?;
    private var _staleTimer as Timer.Timer?;

    function initialize() {
        AppBase.initialize();
        _model = new NextTrainModel();
        _hasFetched = false;
        _isFetching = false;
        _fetchedLat = null;
        _fetchedLon = null;
        _staleTimer = null;
    }

    function getModel() as NextTrainModel {
        return _model;
    }

    function onStop(state as Dictionary?) as Void {
        stopStaleTimer();
        try {
            Position.enableLocationEvents(Position.LOCATION_DISABLE, null);
        } catch (ex) {
            // Safe ignore if positioning was never enabled.
        }
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        initPosition();
        fetchDepartures();
        return [new NextTrainView(_model), new NextTrainDelegate(self)];
    }

    private function startStaleTimer() as Void {
        if (_staleTimer != null) {
            return;
        }
        var timer = new Timer.Timer();
        timer.start(method(:onStaleTick), STALE_TICK_MS, true);
        _staleTimer = timer;
    }

    private function stopStaleTimer() as Void {
        var timer = _staleTimer;
        if (timer != null) {
            timer.stop();
            _staleTimer = null;
        }
    }

    function onStaleTick() as Void {
        if (!_model.isCached) {
            stopStaleTimer();
            return;
        }
        if (!_model.isDataFresh()) {
            _model.clearData();
            stopStaleTimer();
        }
        WatchUi.requestUpdate();
    }

    private function initPosition() as Void {
        var needsOneShot = true;

        try {
            var info = Position.getInfo();
            var pos = info.position;
            if (pos != null && info.accuracy != Position.QUALITY_NOT_AVAILABLE) {
                var coords = pos.toDegrees();
                _model.setPosition(coords[0], coords[1], true);
                if (info.accuracy != Position.QUALITY_LAST_KNOWN) {
                    needsOneShot = false;
                }
            }
        } catch (ex) {
            // Keep cached/default station if Position.getInfo fails.
        }

        if (needsOneShot) {
            try {
                Position.enableLocationEvents(Position.LOCATION_ONE_SHOT, method(:onPosition));
            } catch (ex) {
                // Non-fatal: continue with cached/default station order.
            }
        }
    }

    function onPosition(info as Position.Info) as Void {
        var pos = info.position;
        if (pos == null || info.accuracy == Position.QUALITY_NOT_AVAILABLE) {
            return;
        }

        var coords = pos.toDegrees();
        var lat = coords[0];
        var lon = coords[1];
        var reordered = _model.setPosition(lat, lon, true);

        if (shouldRefetchForPosition(lat, lon)) {
            fetchDepartures();
        } else if (reordered) {
            WatchUi.requestUpdate();
        }
    }

    private function shouldRefetchForPosition(lat as Double, lon as Double) as Boolean {
        if (!_hasFetched) {
            return false;
        }
        var prevLat = _fetchedLat;
        var prevLon = _fetchedLon;
        if (prevLat == null || prevLon == null) {
            return true;
        }
        return _model.haversineKm(prevLat, prevLon, lat, lon) >= REFETCH_DISTANCE_KM;
    }

    private function appendQueryParam(url as String, key as String, value as String) as String {
        var separator = url.find("?") != null ? "&" : "?";
        return url + separator + key + "=" + value;
    }

    private function buildRequestUrl(
        baseUrl as String,
        profileCode as String,
        showOptional as Boolean,
        lat as Double?,
        lon as Double?
    ) as String {
        var url = baseUrl;
        if (profileCode.length() > 0) {
            url = appendQueryParam(url, "profile", Communications.encodeURL(profileCode));
        }
        if (showOptional) {
            url = appendQueryParam(url, "show_optional", "true");
        }
        if (lat != null && lon != null) {
            url = appendQueryParam(url, "lat", lat.format("%.5f"));
            url = appendQueryParam(url, "lon", lon.format("%.5f"));
        }
        return url;
    }

    function fetchDepartures() as Void {
        if (_isFetching) {
            return;
        }

        var baseUrl = _model.getEndpointUrl();
        if (baseUrl.length() == 0) {
            _model.isLoading = false;
            _model.errorMessage = "No URL set";
            WatchUi.requestUpdate();
            return;
        }

        var token = _model.getAuthToken();
        if (token.length() == 0) {
            _model.isLoading = false;
            _model.errorMessage = "No token set";
            WatchUi.requestUpdate();
            return;
        }

        var profileCode = _model.getProfileCode();
        var showOptional = _model.getShowOptional();
        var lat = _model.getLastLat();
        var lon = _model.getLastLon();
        var url = buildRequestUrl(baseUrl, profileCode, showOptional, lat, lon);

        _hasFetched = true;
        _isFetching = true;
        _fetchedLat = lat;
        _fetchedLon = lon;
        _model.isLoading = true;
        WatchUi.requestUpdate();

        var options = {
            :method => Communications.HTTP_REQUEST_METHOD_GET,
            :headers => {
                "Authorization" => "Bearer " + token,
                "apikey" => token,
                "Accept" => "application/json",
            },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON,
        };

        try {
            Communications.makeWebRequest(
                url,
                null,
                options,
                method(:onReceive)
            );
        } catch (ex) {
            _isFetching = false;
            _model.isLoading = false;
            _model.errorMessage = "Request failed";
            WatchUi.requestUpdate();
        }
    }

    function onReceive(responseCode as Number, data as Dictionary or String or Null) as Void {
        _isFetching = false;
        _model.isLoading = false;

        if (responseCode == 200 && data instanceof Dictionary) {
            if (_model.saveAndApply(data)) {
                stopStaleTimer();
                WatchUi.requestUpdate();
                return;
            }
            _model.errorMessage = "Bad payload";
        } else if (responseCode < 0) {
            _model.errorMessage = "Offline";
        } else if (responseCode == 404) {
            _model.errorMessage = "Bad profile";
        } else {
            var fallback = "HTTP " + responseCode.toString();
            if (data instanceof Dictionary) {
                _model.errorMessage = _model.mapErrorCode(data.get("code") as Object?, fallback);
            } else {
                _model.errorMessage = fallback;
            }
        }

        if (_model.isDataFresh()) {
            _model.isCached = true;
            startStaleTimer();
        } else {
            _model.clearData();
            stopStaleTimer();
        }
        WatchUi.requestUpdate();
    }
}
