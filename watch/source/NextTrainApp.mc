import Toybox.Application;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.WatchUi;

class NextTrainApp extends Application.AppBase {
    private var _model as NextTrainModel;

    function initialize() {
        AppBase.initialize();
        _model = new NextTrainModel();
    }

    function getModel() as NextTrainModel {
        return _model;
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        fetchDepartures();
        return [new NextTrainView(_model), new NextTrainDelegate(self)];
    }

    function fetchDepartures() as Void {
        var url = _model.getEndpointUrl();
        if (url.length() == 0) {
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
