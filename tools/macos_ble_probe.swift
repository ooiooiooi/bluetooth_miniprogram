import CoreBluetooth
import Foundation

private let serviceUUID = CBUUID(string: "FFE0")
private let writeUUID = CBUUID(string: "FFE1")
private let notifyUUID = CBUUID(string: "FFE2")

final class BLEProbe: NSObject, CBPeripheralManagerDelegate {
    private var manager: CBPeripheralManager!
    private var notifyCharacteristic: CBMutableCharacteristic?

    override init() {
        super.init()
        manager = CBPeripheralManager(delegate: self, queue: .main)
    }

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        guard peripheral.state == .poweredOn else {
            print("[BLE] unavailable state=\(peripheral.state.rawValue)")
            return
        }

        let writeCharacteristic = CBMutableCharacteristic(
            type: writeUUID,
            properties: [.write, .writeWithoutResponse],
            value: nil,
            permissions: [.writeable]
        )
        let notifyCharacteristic = CBMutableCharacteristic(
            type: notifyUUID,
            properties: [.notify, .read],
            value: nil,
            permissions: [.readable]
        )
        self.notifyCharacteristic = notifyCharacteristic

        let service = CBMutableService(type: serviceUUID, primary: true)
        service.characteristics = [writeCharacteristic, notifyCharacteristic]
        peripheral.removeAllServices()
        peripheral.add(service)
        print("[BLE] powered on, registering FFE0")
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        if let error {
            print("[BLE] service registration failed: \(error)")
            return
        }
        peripheral.startAdvertising([
            CBAdvertisementDataLocalNameKey: "CBSwift",
            CBAdvertisementDataServiceUUIDsKey: [serviceUUID]
        ])
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        if let error {
            print("[BLE] advertising failed: \(error)")
            return
        }
        print("[BLE] CBSwift advertising, waiting for iPhone")
    }

    func peripheralManager(
        _ peripheral: CBPeripheralManager,
        central: CBCentral,
        didSubscribeTo characteristic: CBCharacteristic
    ) {
        print("[BLE] subscribed central=\(central.identifier.uuidString) mtu=\(central.maximumUpdateValueLength)")
        guard let notifyCharacteristic else { return }
        let greeting = Data("CBSwift ready".utf8)
        let accepted = peripheral.updateValue(greeting, for: notifyCharacteristic, onSubscribedCentrals: [central])
        print("[BLE] greeting queued=\(accepted)")
    }

    func peripheralManager(
        _ peripheral: CBPeripheralManager,
        central: CBCentral,
        didUnsubscribeFrom characteristic: CBCharacteristic
    ) {
        print("[BLE] unsubscribed central=\(central.identifier.uuidString)")
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        request.value = Data("CBSwift ready".utf8)
        peripheral.respond(to: request, withResult: .success)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for request in requests {
            let bytes = request.value ?? Data()
            print("[BLE] write bytes=\(bytes.count) hex=\(bytes.map { String(format: "%02X", $0) }.joined())")
        }
        if let request = requests.first {
            peripheral.respond(to: request, withResult: .success)
        }
    }
}

let probe = BLEProbe()
print("[BLE] native CoreBluetooth probe starting")
RunLoop.main.run()
