import Toybox.Lang;
import Toybox.WatchUi;

class NextTrainDelegate extends WatchUi.BehaviorDelegate {
    private var _app as NextTrainApp;

    function initialize(app as NextTrainApp) {
        BehaviorDelegate.initialize();
        _app = app;
    }

    // Touch swipe is primary navigation on both fr165m and vivoactive5.
    function onSwipe(swipeEvent as WatchUi.SwipeEvent) as Boolean {
        var model = _app.getModel();
        var direction = swipeEvent.getDirection();

        if (direction == WatchUi.SWIPE_LEFT) {
            model.nextCard();
            WatchUi.requestUpdate();
            return true;
        }
        if (direction == WatchUi.SWIPE_RIGHT) {
            model.prevCard();
            WatchUi.requestUpdate();
            return true;
        }
        if (direction == WatchUi.SWIPE_UP) {
            model.nextStop();
            WatchUi.requestUpdate();
            return true;
        }
        if (direction == WatchUi.SWIPE_DOWN) {
            model.prevStop();
            WatchUi.requestUpdate();
            return true;
        }
        return false;
    }

    // Physical Up/Down buttons support on Forerunner 165 Music.
    function onNextPage() as Boolean {
        _app.getModel().nextStop();
        WatchUi.requestUpdate();
        return true;
    }

    function onPreviousPage() as Boolean {
        _app.getModel().prevStop();
        WatchUi.requestUpdate();
        return true;
    }

    // Tap or Start button triggers a manual refresh.
    function onSelect() as Boolean {
        _app.fetchDepartures();
        return true;
    }
}
