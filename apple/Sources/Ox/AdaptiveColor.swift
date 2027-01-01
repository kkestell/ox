import SwiftUI

// AdaptiveColor is one color in light mode and another in dark. These are the
// web app's, and stay the same whatever accent color the user's Mac has.
struct AdaptiveColor: ShapeStyle {
    let light: Color
    let dark: Color

    func resolve(in environment: EnvironmentValues) -> Color {
        environment.colorScheme == .dark ? dark : light
    }

    static let sidebar = AdaptiveColor(light: Color(white: 250 / 255), dark: Color(white: 23 / 255))
    static let selectedRow = AdaptiveColor(light: Color(white: 245 / 255), dark: Color(white: 38 / 255))
    static let secondary = AdaptiveColor(light: Color(white: 115 / 255), dark: Color(white: 161 / 255))
    // heading is a workspace's name, over the sessions in it.
    static let heading = AdaptiveColor(light: Color(white: 138 / 255), dark: Color(white: 125 / 255))
    // searchMatch is a word searched for, in an iPhone's result.
    static let searchMatch = AdaptiveColor(
        light: Color(red: 154 / 255, green: 107 / 255, blue: 0), dark: Color(red: 1, green: 214 / 255, blue: 10 / 255))
    static let guide = AdaptiveColor(light: Color(white: 213 / 255), dark: Color(white: 62 / 255))
    static let accent = AdaptiveColor(
        light: Color(red: 0, green: 122 / 255, blue: 1), dark: Color(red: 10 / 255, green: 132 / 255, blue: 1))
    static let success = AdaptiveColor(
        light: Color(red: 52 / 255, green: 199 / 255, blue: 89 / 255),
        dark: Color(red: 48 / 255, green: 209 / 255, blue: 88 / 255))
    static let added = AdaptiveColor(
        light: Color(red: 31 / 255, green: 138 / 255, blue: 59 / 255),
        dark: Color(red: 48 / 255, green: 209 / 255, blue: 88 / 255))
    static let error = AdaptiveColor(
        light: Color(red: 229 / 255, green: 0, blue: 0), dark: Color(red: 1, green: 100 / 255, blue: 103 / 255))
    static let changed = AdaptiveColor(
        light: Color(red: 217 / 255, green: 130 / 255, blue: 0), dark: Color(red: 1, green: 159 / 255, blue: 10 / 255))
    static let waiting = AdaptiveColor(
        light: Color(red: 217 / 255, green: 130 / 255, blue: 0), dark: Color(red: 1, green: 159 / 255, blue: 10 / 255))
    static let idle = AdaptiveColor(
        light: Color(red: 174 / 255, green: 174 / 255, blue: 178 / 255),
        dark: Color(red: 99 / 255, green: 99 / 255, blue: 102 / 255))
}
