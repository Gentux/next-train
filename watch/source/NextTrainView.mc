import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

class NextTrainView extends WatchUi.View {
    private const TEXT_PRIMARY = 0xFFFFFF;
    private const TEXT_MUTED = 0xA8B0BE;
    private const TEXT_DARK = 0x0C0D10;
    private const DOT_INACTIVE = 0x454B59;
    private const WARN_COLOR = 0xF5B971;

    private var _model as NextTrainModel;

    function initialize(model as NextTrainModel) {
        View.initialize();
        _model = model;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var w = dc.getWidth();
        var h = dc.getHeight();
        var cx = w / 2;

        dc.setColor(TEXT_PRIMARY, Graphics.COLOR_BLACK);
        dc.clear();

        var stop = _model.getCurrentStop();
        var card = _model.getCurrentCard();
        var elapsedMin = _model.isCached ? _model.getElapsedMinutes() : 0;

        if (stop == null) {
            drawEmptyState(dc, cx, h, "No nearby stops");
            return;
        }

        if (card == null) {
            var stopError = _model.getStopErrorMessage(stop);
            if (stopError != null) {
                drawStopErrorState(dc, w, cx, h, stop, stopError, elapsedMin);
                return;
            }
            drawEmptyState(dc, cx, h, "No departures");
            return;
        }

        var rawNextList = getNextList(card);
        var nextList = adjustNextList(rawNextList, elapsedMin);
        var firstDropped = (elapsedMin > 0 && rawNextList.size() > 0 &&
            rawNextList[0] instanceof Number && ((rawNextList[0] as Number) - elapsedMin) < 0);

        var lineCode = getStringField(card, "line", "R");
        var lineColor = _model.parseHexColor(card.get("color") as Object?);
        var stopName = getStringField(stop, "name", "");
        var title = getStringField(card, "title", "");
        var rawDirection = extractDirection(title);
        var direction = truncateToWidth(dc, rawDirection, Graphics.FONT_XTINY, (w * 78) / 100);
        var timeStr = firstDropped ? "" : getStringField(card, "time", "");
        var platform = firstDropped ? null : getOptionalString(card, "platform");

        // Top row: [line] badge + station name (truncated cleanly for round screen)
        drawHeader(dc, w, cx, (h * 16) / 100, lineCode, lineColor, stopName);

        // Direction subtitle
        dc.setColor(TEXT_MUTED, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 27) / 100,
            Graphics.FONT_XTINY,
            direction,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Primary departure countdown
        drawPrimaryMinutes(dc, cx, (h * 45) / 100, nextList);

        // Real clock time + optional platform (omit separator when platform is null)
        var metaText = formatTimeAndPlatform(timeStr, platform);
        dc.setColor(TEXT_PRIMARY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 61) / 100,
            Graphics.FONT_SMALL,
            metaText,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        // Following departure
        if (nextList.size() > 1) {
            var following = nextList[1];
            if (following instanceof Number) {
                dc.setColor(TEXT_MUTED, Graphics.COLOR_TRANSPARENT);
                dc.drawText(
                    cx,
                    (h * 73) / 100,
                    Graphics.FONT_SMALL,
                    "next: " + following.toString() + "m",
                    Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
                );
            }
        }

        // Card position dots
        drawIndicators(dc, cx, (h * 83) / 100, lineColor);

        // Subtle status line at the bottom edge (loading / stale / error)
        drawStatusFooter(dc, cx, (h * 90) / 100, elapsedMin);
    }

    private function drawEmptyState(
        dc as Graphics.Dc,
        cx as Number,
        h as Number,
        fetchedFallback as String
    ) as Void {
        var message = "No data";
        var color = TEXT_MUTED;

        if (_model.isLoading) {
            message = "Fetching data...";
        } else if (_model.errorMessage != null) {
            message = _model.errorMessage as String;
            color = WARN_COLOR;
        } else if (_model.fetchedAtSec != null) {
            message = fetchedFallback;
        }

        dc.setColor(_model.DEFAULT_LINE_COLOR, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 38) / 100,
            Graphics.FONT_SMALL,
            "Next Train",
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 52) / 100,
            Graphics.FONT_SMALL,
            message,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(TEXT_MUTED, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 66) / 100,
            Graphics.FONT_XTINY,
            "Tap to refresh",
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    private function drawStopErrorState(
        dc as Graphics.Dc,
        w as Number,
        cx as Number,
        h as Number,
        stop as Dictionary,
        errorLabel as String,
        elapsedMin as Number
    ) as Void {
        var stopName = getStringField(stop, "name", "");
        var displayName = truncateToWidth(dc, stopName, Graphics.FONT_SMALL, (w * 70) / 100);

        dc.setColor(TEXT_PRIMARY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 18) / 100,
            Graphics.FONT_SMALL,
            displayName,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(WARN_COLOR, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 48) / 100,
            Graphics.FONT_SMALL,
            errorLabel,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        var hint = _model.stops.size() > 1 ? "Swipe for other stops" : "Tap to refresh";
        dc.setColor(TEXT_MUTED, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            cx,
            (h * 64) / 100,
            Graphics.FONT_XTINY,
            hint,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        drawStatusFooter(dc, cx, (h * 90) / 100, elapsedMin);
    }

    private function drawHeader(
        dc as Graphics.Dc,
        w as Number,
        cx as Number,
        y as Number,
        lineCode as String,
        lineColor as Number,
        stopName as String
    ) as Void {
        var badgeHeight = 30;
        var badgeTextWidth = dc.getTextWidthInPixels(lineCode, Graphics.FONT_XTINY);
        var badgeWidth = badgeTextWidth + 16;
        if (badgeWidth < 30) {
            badgeWidth = 30;
        }
        var gap = 10;
        var maxHeaderWidth = (w * 70) / 100;
        var maxNameWidth = maxHeaderWidth - badgeWidth - gap;
        if (maxNameWidth < 60) {
            maxNameWidth = 60;
        }
        var displayName = truncateToWidth(dc, stopName, Graphics.FONT_SMALL, maxNameWidth);
        var nameWidth = dc.getTextWidthInPixels(displayName, Graphics.FONT_SMALL);
        var totalWidth = badgeWidth + gap + nameWidth;
        var startX = cx - (totalWidth / 2);

        dc.setColor(lineColor, Graphics.COLOR_TRANSPARENT);
        dc.fillRoundedRectangle(startX, y - (badgeHeight / 2), badgeWidth, badgeHeight, 6);

        dc.setColor(TEXT_DARK, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            startX + (badgeWidth / 2),
            y,
            Graphics.FONT_XTINY,
            lineCode,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
        );

        dc.setColor(TEXT_PRIMARY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            startX + badgeWidth + gap,
            y,
            Graphics.FONT_SMALL,
            displayName,
            Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    private function drawPrimaryMinutes(
        dc as Graphics.Dc,
        cx as Number,
        y as Number,
        nextList as Array
    ) as Void {
        if (nextList.size() == 0 || !(nextList[0] instanceof Number)) {
            dc.setColor(TEXT_MUTED, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                cx,
                y,
                Graphics.FONT_LARGE,
                "—",
                Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
            );
            return;
        }

        var mins = (nextList[0] as Number).toString();
        var unit = " min";
        var numWidth = dc.getTextWidthInPixels(mins, Graphics.FONT_NUMBER_HOT);
        var unitWidth = dc.getTextWidthInPixels(unit, Graphics.FONT_SMALL);
        var totalWidth = numWidth + unitWidth;
        var startX = cx - (totalWidth / 2);

        dc.setColor(TEXT_PRIMARY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            startX,
            y,
            Graphics.FONT_NUMBER_HOT,
            mins,
            Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER
        );
        dc.drawText(
            startX + numWidth,
            y + 8,
            Graphics.FONT_SMALL,
            unit,
            Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER
        );
    }

    private function drawIndicators(
        dc as Graphics.Dc,
        cx as Number,
        y as Number,
        lineColor as Number
    ) as Void {
        var cardCount = _model.getCurrentCards().size();
        if (cardCount <= 1) {
            return;
        }

        var dotRadius = 4;
        var spacing = 16;
        var totalWidth = (cardCount - 1) * spacing;
        var startX = cx - (totalWidth / 2);

        for (var i = 0; i < cardCount; i++) {
            var color = (i == _model.cardIndex) ? lineColor : DOT_INACTIVE;
            dc.setColor(color, Graphics.COLOR_TRANSPARENT);
            dc.fillCircle(startX + (i * spacing), y, dotRadius);
        }
    }

    private function drawStatusFooter(
        dc as Graphics.Dc,
        cx as Number,
        y as Number,
        elapsedMin as Number
    ) as Void {
        var text = null as String?;
        var color = TEXT_MUTED;

        if (_model.isLoading) {
            text = "Updating...";
        } else if (_model.errorMessage != null) {
            if (_model.isCached) {
                var ageStr = elapsedMin == 0 ? "<1m" : (elapsedMin.toString() + "m");
                text = (_model.errorMessage as String) + " • " + ageStr + " ago";
            } else {
                text = _model.errorMessage as String;
            }
            color = WARN_COLOR;
        }

        if (text != null) {
            dc.setColor(color, Graphics.COLOR_TRANSPARENT);
            dc.drawText(
                cx,
                y,
                Graphics.FONT_XTINY,
                text,
                Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER
            );
        }
    }

    private function adjustNextList(rawNext as Array, elapsedMin as Number) as Array {
        if (elapsedMin <= 0) {
            return rawNext;
        }
        var adjusted = [] as Array;
        for (var i = 0; i < rawNext.size(); i++) {
            var item = rawNext[i];
            if (item instanceof Number) {
                var rem = item - elapsedMin;
                if (rem >= 0) {
                    adjusted.add(rem);
                }
            }
        }
        return adjusted;
    }

    private function truncateToWidth(
        dc as Graphics.Dc,
        text as String,
        font as Graphics.FontType,
        maxWidth as Number
    ) as String {
        if (dc.getTextWidthInPixels(text, font) <= maxWidth) {
            return text;
        }
        var ellipsis = "...";
        var end = text.length() - 1;
        while (end > 0) {
            var sub = text.substring(0, end);
            if (sub != null) {
                var candidate = sub + ellipsis;
                if (dc.getTextWidthInPixels(candidate, font) <= maxWidth) {
                    return candidate;
                }
            }
            end--;
        }
        return ellipsis;
    }

    private function formatTimeAndPlatform(timeStr as String, platform as String?) as String {
        var displayTime = timeStr.length() > 0 ? timeStr : "—";
        if (platform != null && platform.length() > 0) {
            return displayTime + " • " + platform;
        }
        return displayTime;
    }

    private function extractDirection(title as String) as String {
        var arrowIdx = title.find("→");
        if (arrowIdx != null) {
            var sub = title.substring(arrowIdx, title.length());
            if (sub != null) {
                return sub;
            }
        }
        return title;
    }

    private function getStringField(dict as Dictionary, key as String, fallback as String) as String {
        var value = dict.get(key);
        if (value instanceof String) {
            return value;
        }
        return fallback;
    }

    private function getOptionalString(dict as Dictionary, key as String) as String? {
        var value = dict.get(key);
        if (value instanceof String && value.length() > 0) {
            return value;
        }
        return null;
    }

    private function getNextList(card as Dictionary) as Array {
        var value = card.get("next");
        if (value instanceof Array) {
            return value;
        }
        return [] as Array;
    }
}
