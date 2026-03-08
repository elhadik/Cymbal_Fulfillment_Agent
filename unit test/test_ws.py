import asyncio
import websockets
import json

async def test_agent():
    uri = "ws://0.0.0.0:8080/ws"
    try:
        async with websockets.connect(uri) as websocket:
            print("Connected to WebSocket")
            
            # Trigger with a simple text
            msg = {"text": "I am putting a barcode in front of the camera for an order of insulin and creon. Scan it."}
            await websocket.send(json.dumps(msg))
            print("Sent trigger text.")
            
            while True:
                response = await asyncio.wait_for(websocket.recv(), timeout=20.0)
                data = json.loads(response)
                
                if "text" in data:
                    print(f"Agent Text: {data['text']}")
                elif "widget" in data:
                    print(f"Widget Triggered: {data['widget']}")
                    if data['widget'] == 'medication_item':
                        print(f"  -> Medication Details: {data.get('medication_name')}")
                        print("Simulating human click...")
                        # Wait a little bit
                        await asyncio.sleep(2)
                        test_confirm = {"text": f"I've added {data.get('medication_name')} to the package."}
                        print(f"Sending confirmation: {test_confirm['text']}")
                        await websocket.send(json.dumps(test_confirm))
                    
                    if data['widget'] == 'scan_barcode':
                        print(f"  -> Scan Barcode tool called!")

                    if data['widget'] == 'route_map':
                        print(f"  -> Route Map Widget triggered!")
                        print("Simulating human click on Print...")
                        await asyncio.sleep(2)
                        test_confirm = {"text": "I have printed the route."}
                        await websocket.send(json.dumps(test_confirm))
                        break # End test successfully

            # Wait a few more seconds just to let any final messages arrive
            await asyncio.sleep(3)
            print("Test sequence finished properly.")
    except websockets.exceptions.ConnectionClosed:
        print("Connection closed")
    except Exception as e:
        print(f"Error: {e}")

if __name__ == "__main__":
    asyncio.run(test_agent())
