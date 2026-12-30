import Toybox.Application;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.Position;
import Toybox.WatchUi;

class NextTrainApp extends Application.AppBase {
    private const REFETCH_DISTANCE_KM = 1.0d;
    private var _model as NextTrainModel;
    private var _hasFetched as Boolean;
    private var _fetchedLat as Double?;
    private var _fetchedLon as Double?;

    function initialize() {
        AppBase.initialize();
        _model = new NextTrainModel();
        _hasFetched = false;
        _fetchedLat = null;
        _fetchedLon = null;
    }

    function getModel() as NextTrainModel {
        return _model;
    }

    function onStop(state as Dictionary?) as Void {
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

    private function buildRequestUrl(baseUrl as String, lat as Double?, lon as Double?) as String {
        if (lat == null || lon == null) {
            return baseUrl;
        }
        var separator = baseUrl.find("?") != null ? "&" : "?";
        return baseUrl + separator + "lat=" + lat.format("%.5f") + "&lon=" + lon.format("%.5f");
    }

    function fetchDepartures() as Void {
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

        var lat = _model.getLastLat();
        var lon = _model.getLastLon();
        var url = buildRequestUrl(baseUrl, lat, lon);

        _hasFetched = true;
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

        Communications.makeWebRequest(
            url,
            null,
            options,
            method(:onReceive)
        );
    }

    function onReceive(responseCode as Number, data as Dictionary or String or Null) as Void {
        _model.isLoading = false;

        if (responseCode == 200 && data instanceof Dictionary) {
            if (_model.saveAndApply(data)) {
                WatchUi.requestUpdate();
                return;
            }
            _model.errorMessage = "Bad payload";
        } else if (responseCode < 0) {
            _model.errorMessage = "Offline";
        } else {
            _model.errorMessage = "HTTP " + responseCode.toString();
        }

        if (_model.hasData()) {
            _model.isCached = true;
        }
        WatchUi.requestUpdate();
    }
}
