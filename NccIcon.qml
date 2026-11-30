import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

Item {
  id: root

  property real iconSize: Style.font.icon
  property color color: Commons.Color.foreground
  property color badgeColor: Commons.Color.accent
  property bool live: false
  property bool ready: false
  property string fontFamily: Style.font.family

  width: iconSize
  height: iconSize
  implicitWidth: iconSize
  implicitHeight: iconSize

  // Outer compass ring
  Rectangle {
    anchors.fill: parent
    radius: width / 2
    color: "transparent"
    border.width: Math.max(1.5, Math.round(root.iconSize * 0.11))
    border.color: root.color
    opacity: root.live ? 1.0 : (root.ready ? 0.8 : 0.45)

    Behavior on opacity {
      NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic }
    }
  }

  // Compass needle / Nostr Navigator diamond
  Item {
    anchors.centerIn: parent
    width: root.iconSize * 0.56
    height: width
    rotation: 45

    Rectangle {
      anchors.top: parent.top
      anchors.horizontalCenter: parent.horizontalCenter
      width: Math.max(2, parent.width * 0.46)
      height: parent.height * 0.54
      radius: width / 2
      color: root.live ? root.badgeColor : root.color
      Behavior on color { ColorAnimation { duration: Style.duration(140) } }
    }

    Rectangle {
      anchors.bottom: parent.bottom
      anchors.horizontalCenter: parent.horizontalCenter
      width: Math.max(2, parent.width * 0.42)
      height: parent.height * 0.48
      radius: width / 2
      color: root.color
      opacity: 0.45
    }
  }

  // Live MCP beacon dot at bottom-right
  BorderSurface {
    visible: root.live
    width: Math.max(6, Math.round(parent.width * 0.36))
    height: width
    radius: width / 2
    color: root.badgeColor
    anchors.right: parent.right
    anchors.bottom: parent.bottom
    borderSpec: Border.flat(Commons.Color.popups.background, 1)
  }
}
