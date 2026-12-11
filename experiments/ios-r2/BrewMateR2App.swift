import SwiftUI

@main
struct BrewMateR2App: App {
    var body: some Scene {
        WindowGroup { R2ConnectionScreen() }
    }
}

private struct R2ConnectionScreen: View {
    @StateObject private var connection = R2Connection()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            List {
                Section("Подключение") {
                    Text(connection.status)
                    if connection.phase == .idle || connection.phase == .choosing {
                        Button("Найти R2", action: connection.scan)
                    }
                    if connection.phase == .scanning || connection.phase == .choosing {
                        ForEach(connection.devices) { device in
                            Button(device.name) { connection.choose(device.id) }
                        }
                    }
                    if connection.phase != .idle && connection.phase != .disconnecting {
                        Button(connection.phase == .channelAvailable ? "Отключить" : "Отменить",
                               action: connection.cancel)
                    }
                }
                Section("Границы прототипа") {
                    Text("Только локальная проверка Bluetooth. Измерения, журнал и синхронизация не подключены.")
                }
            }
            .navigationTitle("DiFluid R2")
        }
        .onChange(of: scenePhase) { phase in
            if phase == .background { connection.cancel() }
        }
    }
}
