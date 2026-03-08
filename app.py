import asyncio
import base64
import json
import logging
import os
import signal
import sys
import websockets
from flask import Flask, render_template, request, jsonify
from flask_sock import Sock
from flask_sock import Sock
from simple_websocket import ConnectionClosed
import vertexai


# Load environment variables
from dotenv import load_dotenv
load_dotenv()

# Configure logging
logging.basicConfig(level=logging.INFO)
# logging.getLogger("google.genai").setLevel(logging.DEBUG)
logger = logging.getLogger(__name__)

# Initialize Flask and Sock
app = Flask(__name__)
sock = Sock(app)

# Initialize Vertex AI for Agent Engine
PROJECT_ID = os.environ.get("GOOGLE_CLOUD_PROJECT")
LOCATION = os.environ.get("GOOGLE_CLOUD_REGION")

if PROJECT_ID and LOCATION:
    try:
        vertexai.init(project=PROJECT_ID, location=LOCATION)
        logger.info(f"Initialized Vertex AI with project {PROJECT_ID} and location {LOCATION}")
    except Exception as e:
        logger.error(f"Failed to initialize Vertex AI: {e}")


# Import agent configuration
from agent import client, model_id, config, get_weather, calculate
from google.genai import types

@app.route('/')
def index():
    return render_template('index.html')

@sock.route('/ws')
def ws(ws):
    """
    WebSocket handler for the Live API session.
    """
    logger.info("New WebSocket connection established")
    
    # Run the async session in a synchronous wrapper
    # Since flask-sock runs in a thread, we can use asyncio.run or similar
    # But wait, we need to maintain a persistent connection to the Live API.
    # The Live API client is async. 
    # flask-sock is synchronous by default but can handle async with some workarounds, 
    # OR we can use the `async` keyword if running with an ASGI server like uvicorn as planned.
    
    # However, `flask-sock` with `uvicorn` and `Flask` might be tricky. 
    # Standard Flask routes are sync. `flask-sock` wraps simple-websocket.
    
    # Let's try to run the async loop manually for this connection.
    try:
        asyncio.run(handle_session(ws))
    except Exception as e:
        logger.error(f"WebSocket session error: {e}")
    finally:
        logger.info("WebSocket connection closed")

async def handle_session(ws_client):
    """
    Manages the session between the WebSocket client and the Gemini Live API.
    """
    session = None

    try:
        async with client.aio.live.connect(model=model_id, config=config) as session:
            logger.info("Connected to Gemini Live API")
            
            # Tasks to handle bidirectional communication
            # 1. Receive from WS client -> Send to Live API
            # 2. Receive from Live API -> Send to WS client
            
            async def receive_from_client():
                logger.info("Starting receive_from_client loop")
                while True:
                    try:
                        # This is a blocking call in sync Flask, but we are inside asyncio.run
                        # Wait, `ws_client.receive()` is synchronous in flask-sock.
                        # We need to run it in an executor or use `to_thread`.
                        message = await asyncio.to_thread(ws_client.receive)
                        if message is None:
                            break
                        
                        data = json.loads(message)
                        logger.info(f"Received message from client: {data.keys()}")
                        
                        # Handle different message types
                        if "realtime_input" in data:
                            # Audio or Video data
                            media_chunks = data["realtime_input"]["media_chunks"]
                            for chunk in media_chunks:
                                mime_type = chunk["mime_type"]
                                data_base64 = chunk["data"]
                                
                                logger.info(f"Received media chunk: {mime_type}, size: {len(data_base64)}")

                                await session.send_realtime_input(
                                    media={
                                        "mime_type": mime_type,
                                        "data": base64.b64decode(data_base64)
                                    }
                                )
                                logger.info(f"Sent media chunk to Live API: {mime_type}")
                        
                        elif "image" in data:
                            # Handle image as client_content
                            mime_type = data["image"]["mime_type"]
                            data_base64 = data["image"]["data"]
                            
                            logger.info(f"Received image: {mime_type}, size: {len(data_base64)}")
                            
                            await session.send_client_content(
                                turns=[types.Content(role="user", parts=[
                                    types.Part(inline_data=types.Blob(
                                        mime_type=mime_type,
                                        data=base64.b64decode(data_base64)
                                    ))
                                ])],
                                turn_complete=False # Allow text to follow
                            )
                            logger.info(f"Sent image as client_content to Live API: {mime_type}")
                        
                        elif "text" in data:
                            # Handle text input
                            text = data["text"]
                            try:
                                await session.send_client_content(
                                    turns=[types.Content(role="user", parts=[types.Part(text=text)])],
                                    turn_complete=True
                                )
                            except Exception as inner_e:
                                logger.warning(f"Could not send text to live api (likely overlapping turn): {inner_e}")
                                
                    except ConnectionClosed:
                        logger.info("Client disconnected")
                        break
                    except Exception as e:
                        logger.error(f"Error receiving from client: {e}")
                        break

            async def send_to_client():
                try:
                    logger.info("Starting send_to_client loop")
                    while True:
                        # logger.info("Calling session.receive()")
                        async for chunk in session.receive():
                            # logger.info(f"Received chunk from server: {chunk}")
                            # Process server content (audio/text)
                            if chunk.server_content:
                                model_turn = chunk.server_content.model_turn
                                if model_turn:
                                    parts = model_turn.parts
                                    for part in parts:
                                        if part.inline_data:
                                            # Audio
                                            msg = {
                                                "audio": {
                                                    "data": base64.b64encode(part.inline_data.data).decode('utf-8'),
                                                    "mime_type": part.inline_data.mime_type
                                                }
                                            }
                                            await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                            # logger.info("Sent audio chunk to client")
                                        elif part.text:
                                            # Text
                                            msg = {
                                                "text": part.text
                                            }
                                            await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                            logger.info(f"Sent text chunk to client: {part.text}")

                            # Check for tool calls
                            if chunk.tool_call:
                                logger.info(f"Received tool call: {chunk.tool_call}")
                                function_responses = []
                                for function_call in chunk.tool_call.function_calls:
                                    name = function_call.name
                                    args = function_call.args
                                    call_id = function_call.id
                                    
                                    result = None
                                    if name == "get_weather":
                                        result = get_weather(location=args.get("location"))
                                    elif name == "calculate":
                                        result = calculate(expression=args.get("expression"))
                                    elif name == "consult_return_agent":
                                        user_msg = args.get("user_message")
                                        logger.info(f"Mocking Return Agent with: {user_msg}")
                                        result = "This is a demo. I can help process your return. Please show the item to the camera."
                                    elif name == "show_return_widget":
                                        item_name = args.get("item_name", "Medicine")
                                        logger.info(f"Sending show_return_widget to client for {item_name}")
                                        
                                        # Send widget instruction to client UI
                                        msg = {
                                            "widget": "return_item",
                                            "item_name": item_name
                                        }
                                        await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                        
                                        result = "Widget successfully displayed to the user."
                                        
                                    elif name == "show_return_label_widget":
                                        item_name = args.get("item_name", "Medicine")
                                        logger.info(f"Sending show_return_label_widget to client for {item_name}")
                                        
                                        # Send widget instruction to client UI
                                        msg = {
                                            "widget": "return_label",
                                            "item_name": item_name
                                        }
                                        await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                        
                                        result = "Shipping label widget successfully displayed to the user."
                                        
                                    elif name == "draw_bounding_box":
                                        logger.info(f"Sending bounding box to client: {args}")
                                        msg = {
                                            "widget": "bounding_box",
                                            "coordinates": [args.get("ymin"), args.get("xmin"), args.get("ymax"), args.get("xmax")]
                                        }
                                        await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                        result = "Bounding box successfully drawn on the screen."

                                    elif name == "show_medication_widget":
                                        medication_name = args.get("medication_name", "Insulin")
                                        logger.info(f"Sending show_medication_widget to client for {medication_name}")
                                        
                                        # Send widget instruction to client UI
                                        msg = {
                                            "widget": "medication_item",
                                            "medication_name": medication_name
                                        }
                                        await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                        
                                        result = f"Widget successfully displayed for {medication_name}."

                                    elif name == "consult_best_route_agent":
                                        logger.info("Initializing Best Route Agent subagent simulation")
                                        result = "Route agent engaged. Proceed with providing the distance and location to the user."

                                    elif name == "show_route_widget":
                                        logger.info("Sending show_route_widget command to client")
                                        msg = {
                                            "widget": "route_map"
                                        }
                                        await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                        result = "Route map widget successfully displayed."

                                    elif name == "scan_barcode":
                                        logger.info("Sending scan_barcode command to client")
                                        msg = {
                                            "widget": "scan_barcode"
                                        }
                                        await asyncio.to_thread(ws_client.send, json.dumps(msg))
                                        result = "Barcode successfully scanned."
                                    
                                    if result:
                                        function_responses.append(types.FunctionResponse(
                                            name=name,
                                            response={"result": result},
                                            id=call_id
                                        ))
                                
                                if function_responses:
                                    await session.send_tool_response(function_responses=function_responses)
                                    logger.info(f"Sent tool responses for {[fr.name for fr in function_responses]}")

                except ConnectionClosed:
                    logger.info("Connection closed during receive")
                except Exception as e:
                    logger.error(f"Error in send_to_client: {e}")
                finally:
                    logger.info("send_to_client loop finished")

            await asyncio.gather(receive_from_client(), send_to_client())

    except Exception as e:
        logger.error(f"Session error: {e}")


if __name__ == '__main__':
    # We will run this with uvicorn in production, but for testing:
    app.run(host='0.0.0.0', port=8080)
