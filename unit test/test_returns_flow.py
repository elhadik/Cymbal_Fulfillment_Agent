import asyncio
import websockets
import json

async def test_integration():
    uri = "ws://localhost:8080/ws"
    async with websockets.connect(uri) as websocket:
        print("Connected to WebSocket")
        
        async def send_text(text):
            message = {"text": text}
            await websocket.send(json.dumps(message))
            print(f"User: {text}")

        async def send_tool_response(call_id, name, response):
            msg = {
                "tool_responses": [
                    {
                        "call_id": call_id,
                        "name": name,
                        "response": response
                    }
                ]
            }
            await websocket.send(json.dumps(msg))
            print(f"Sent tool response for {name}")

        # Step 1: Say hello
        await send_text("hello")
        
        while True:
            try:
                response = await websocket.recv()
                data = json.loads(response)
                
                if "text" in data:
                    print(f"Agent: {data['text']}")
                    text = data["text"].lower()
                    
                    if "how can i help" in text or "assist" in text:
                        # Step 2: I want to return a medicine
                        await asyncio.sleep(1)
                        await send_text("I would like to return a medicine I received by mistake")

                elif "tool_calls" in data:
                    for call in data["tool_calls"]:
                        call_id = call.get("call_id")
                        name = call.get("name")
                        args = call.get("args", {})
                        print(f"Agent called tool: {name} with args: {args}")

                        if name == "draw_bounding_box":
                            # Step 4: After drawing box, it should ask for barcode
                            await send_tool_response(call_id, name, {"status": "success"})
                            print("Simulated drawing bounding box.")
                            
                        elif name == "scan_barcode":
                            # Step 6: wait for scan barcode to complete, then display return widget
                            await send_tool_response(call_id, name, {"status": "success"})
                            print("Simulated scanning barcode.")
                            
                        elif name == "show_return_widget":
                            # Step 7: simulate user confirming return widget
                            await send_tool_response(call_id, name, {"status": "success", "user_confirmed": True})
                            print("Simulated user clicking confirm on widget.")

                        elif name == "show_return_label_widget":
                            await send_tool_response(call_id, name, {"status": "success"})
                            print("Simulated user viewing return label.")
                            print("=== TEST COMPLETE ===")
                            return

            except websockets.exceptions.ConnectionClosed:
                print("Connection closed")
                break

if __name__ == "__main__":
    asyncio.run(test_integration())
