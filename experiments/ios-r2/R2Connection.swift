import Combine
import CoreBluetooth
import Foundation

/// Foreground transport witness: no measurement commands, raw samples or persistence.
/// All delegate callbacks and user actions run on the main queue.
final class R2Connection: NSObject, ObservableObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    enum Phase: Equatable {
        case idle, waitingForBluetooth, scanning, choosing, connecting, disconnecting, channelAvailable
    }

    struct Device: Identifiable {
        let id: UUID
        let name: String
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var devices: [Device] = []
    @Published private(set) var status = "Bluetooth используется только после нажатия «Найти R2»."

    // The existing BrewMate web transport uses these two UUIDs. The name is not identity proof.
    private let serviceID = CBUUID(string: "00FF")
    private let characteristicID = CBUUID(string: "AA01")
    private var central: CBCentralManager?
    private var candidates: [UUID: CBPeripheral] = [:]
    private var selected: CBPeripheral?
    private var deadline: DispatchWorkItem?
    private var generation = 0

    func scan() {
        guard phase == .idle || phase == .choosing else { return }
        clearCandidates()
        phase = .waitingForBluetooth
        status = "Проверяем Bluetooth…"
        if let central { evaluateRadio(central) }
        else { central = CBCentralManager(delegate: self, queue: .main) }
    }

    func choose(_ id: UUID) {
        guard phase == .scanning || phase == .choosing,
              let central, central.state == .poweredOn, let device = candidates[id] else { return }
        central.stopScan()
        clearCandidates()
        phase = .connecting
        status = "Подключаемся и проверяем канал…"
        selected = device
        device.delegate = self
        central.connect(device)
        armTimeout(seconds: 12) { [weak self] in
            self?.stop("Прибор не ответил вовремя. Завершаем подключение.")
        }
    }

    func cancel() { stop("Остановлено.") }

    private func evaluateRadio(_ manager: CBCentralManager) {
        if manager.state == .poweredOn {
            guard phase == .waitingForBluetooth else { return }
            phase = .scanning
            status = "Ищем DiFluid R2 поблизости…"
            manager.scanForPeripherals(withServices: [serviceID])
            armTimeout(seconds: 10) { [weak self] in
                guard let self, self.phase == .scanning else { return }
                self.central?.stopScan()
                self.phase = self.devices.isEmpty ? .idle : .choosing
                self.status = self.devices.isEmpty ? "R2 не найден. Проверьте, что прибор включён и не подключён к другому приложению." : "Выберите прибор."
            }
        } else if manager.state == .unknown || manager.state == .resetting {
            if phase != .waitingForBluetooth { finish("Bluetooth сброшен. Найдите R2 заново.") }
        } else {
            let message: String
            switch manager.state {
            case .unauthorized: message = "Разрешите Bluetooth для BrewMate R2 в настройках iPhone."
            case .poweredOff: message = "Включите Bluetooth и повторите поиск."
            default: message = "Bluetooth недоступен."
            }
            finish(message)
        }
    }

    private func armTimeout(seconds: Int, action: @escaping () -> Void) {
        invalidateTimeout()
        let token = generation
        let work = DispatchWorkItem { [weak self] in
            guard self?.generation == token else { return }
            action()
        }
        deadline = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(seconds), execute: work)
    }

    private func invalidateTimeout() {
        generation += 1
        deadline?.cancel()
        deadline = nil
    }

    private func clearCandidates() {
        candidates.removeAll()
        devices.removeAll()
    }

    private func stop(_ message: String) {
        invalidateTimeout()
        central?.stopScan()
        clearCandidates()
        status = message
        if let selected, let central {
            // Hold the old lease until its terminal callback; late connects cannot be reused.
            phase = .disconnecting
            central.cancelPeripheralConnection(selected)
        } else {
            phase = .idle
        }
    }

    private func finish(_ message: String) {
        invalidateTimeout()
        central?.stopScan()
        selected?.delegate = nil
        selected = nil
        clearCandidates()
        phase = .idle
        status = message
    }

    private func isConnecting(_ device: CBPeripheral) -> Bool {
        phase == .connecting && selected === device
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) { evaluateRadio(central) }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard phase == .scanning else { return }
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name ?? ""
        guard name.hasPrefix("DiFluid R2"), candidates[peripheral.identifier] == nil else { return }
        candidates[peripheral.identifier] = peripheral
        devices.append(Device(id: peripheral.identifier, name: name))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard isConnecting(peripheral) else {
            if selected === peripheral && phase == .disconnecting { central.cancelPeripheralConnection(peripheral) }
            return
        }
        peripheral.discoverServices([serviceID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard selected === peripheral else { return }
        finish(phase == .disconnecting ? status : "Не удалось подключиться к R2.")
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard selected === peripheral else { return }
        finish(phase == .disconnecting ? status : "R2 отключился. Можно подключить заново.")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard isConnecting(peripheral) else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceID }) else {
            stop("Ожидаемый сервис R2 не найден.")
            return
        }
        peripheral.discoverCharacteristics([characteristicID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard isConnecting(peripheral), service.uuid == serviceID else { return }
        guard error == nil,
              let channel = service.characteristics?.first(where: { $0.uuid == characteristicID }),
              channel.properties.contains(.notify), channel.properties.contains(.write) else {
            stop("Ожидаемый канал R2 не найден.")
            return
        }
        invalidateTimeout()
        phase = .channelAvailable
        status = "Bluetooth подключён, канал найден. Модель и показания ещё не проверены."
    }
}
