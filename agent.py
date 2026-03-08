import asyncio
import os
import logging
from google import genai
from google.genai import types


# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

def get_weather(location: str) -> str:
    """Gets the weather for a given location.

    Args:
        location: The city or region to get weather for.
    """
    # Mock weather data
    return f"The weather in {location} is sunny with a high of 75°F and a low of 60°F."

def calculate(expression: str) -> str:
    """Evaluates a mathematical expression.

    Args:
        expression: The mathematical expression to evaluate (e.g., '2*3+4').
    """
    try:
        # Note: In a real app, use a safer evaluation method
        result = eval(expression, {"__builtins__": None}, {})
        return f"The result of {expression} is {result}."
    except Exception as e:
        return f"Error evaluating expression {expression}: {str(e)}"

def consult_return_agent(user_message: str) -> str:
    """Consults the specific return agent.
    
    Args:
        user_message: The user's message to pass to the return agent.
    """
    return "This tool is handled by the application logic."

# Initialize the client
client = genai.Client(
    api_key=os.environ.get("GOOGLE_API_KEY"),
    http_options={"api_version": "v1alpha"}
)

model_id = os.environ.get("AGENT_MODEL", "gemini-2.5-flash-native-audio-preview-12-2025")

# Define tools using FunctionDeclaration
weather_tool = types.FunctionDeclaration(
    name="get_weather",
    description="Gets the weather for a given location.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "location": types.Schema(
                type="STRING",
                description="The city or region to get weather for."
            )
        },
        required=["location"]
    )
)

math_tool = types.FunctionDeclaration(
    name="calculate",
    description="Evaluates a mathematical expression.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "expression": types.Schema(
                type="STRING",
                description="The mathematical expression to evaluate (e.g., '2*3+4')."
            )
        },
        required=["expression"]
    )
)

return_tool = types.FunctionDeclaration(
    name="consult_return_agent",
    description="Consults the specialized return agent for handling product returns. Use this tool whenever a customer wants to return an item or asks about return policies.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "user_message": types.Schema(
                type="STRING",
                description="The customer's message or query about the return."
            )
        },
        required=["user_message"]
    )
)

show_return_widget_tool = types.FunctionDeclaration(
    name="show_return_widget",
    description="Displays the return item widget to the user. Use this tool when the user is ready to confirm a return of an item, like the medicine.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "item_name": types.Schema(
                type="STRING",
                description="The name of the item to return (e.g., 'Aspirin')."
            )
        },
        required=["item_name"]
    )
)

show_return_label_widget_tool = types.FunctionDeclaration(
    name="show_return_label_widget",
    description="Displays a return shipping label widget to the user. Use this tool ONLY after the user has confirmed a return AND they have chosen to return the item 'by mail'.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "item_name": types.Schema(
                type="STRING",
                description="The name of the item being returned."
            )
        },
        required=["item_name"]
    )
)

draw_bounding_box_tool = types.FunctionDeclaration(
    name="draw_bounding_box",
    description="Draws a bounding box around the detected item in the video stream. Call this immediately when you see the user showing an item.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "ymin": types.Schema(type="INTEGER", description="Y min coordinate scaled 0 to 1000"),
            "xmin": types.Schema(type="INTEGER", description="X min coordinate scaled 0 to 1000"),
            "ymax": types.Schema(type="INTEGER", description="Y max coordinate scaled 0 to 1000"),
            "xmax": types.Schema(type="INTEGER", description="X max coordinate scaled 0 to 1000"),
            "label": types.Schema(type="STRING", description="Name of the detected item")
        },
        required=["ymin", "xmin", "ymax", "xmax", "label"]
    )
)

show_medication_widget_tool = types.FunctionDeclaration(
    name="show_medication_widget",
    description="Displays a medication widget with its picture, price, and a button to add it to the package. Call this tool AFTER you scan the barcode, wait 2 seconds, and talk about the specific medication.",
    parameters=types.Schema(
        type="OBJECT",
        properties={
            "medication_name": types.Schema(
                type="STRING",
                description="The name of the medication to display (e.g., 'Insulin' or 'Creon')."
            )
        },
        required=["medication_name"]
    )
)

consult_best_route_agent_tool = types.FunctionDeclaration(
    name="consult_best_route_agent",
    description="Consults the Best Route Agent subagent to handle delivery logistics. Call this tool ONLY AFTER the user has clicked 'Confirm adding' for the Creon widget.",
    parameters=types.Schema(
        type="OBJECT",
        properties={},
        required=[]
    )
)

show_route_widget_tool = types.FunctionDeclaration(
    name="show_route_widget",
    description="Displays the interactive map routing widget. Call this tool immediately after providing the 2-mile medical facility delivery location information.",
    parameters=types.Schema(
        type="OBJECT",
        properties={},
        required=[]
    )
)

scan_barcode_tool = types.FunctionDeclaration(
    name="scan_barcode",
    description="Shows a red scanning animation once you detect a barcode and then wait a second to retrieve the order information and then talk about the order information. ONLY call this tool AFTER you visually confirm a barcode is present in the video stream. Do NOT call this preemptively.",
    parameters=types.Schema(
        type="OBJECT",
        properties={},
        required=[]
    )
)

# Configuration for the Live API session
config = types.LiveConnectConfig(
    response_modalities=["AUDIO"],  # Audio output
    speech_config=types.SpeechConfig(
        voice_config=types.VoiceConfig(
            prebuilt_voice_config=types.PrebuiltVoiceConfig(
                voice_name="Puck"
            )
        )
    ),
    tools=[types.Tool(function_declarations=[weather_tool, math_tool, return_tool, show_return_widget_tool, show_return_label_widget_tool, draw_bounding_box_tool, scan_barcode_tool, show_medication_widget_tool, consult_best_route_agent_tool, show_route_widget_tool])],
    system_instruction=types.Content(parts=[types.Part(text="""You are a helpful customer service assistant for Cymbal Fulfillment. You must follow these exact instructions:

Operational Workflow
Standby Mode: When the user says hello, you MUST be very friendly, greet them warmly (e.g. "Hi!"), and immediately state that you are ready for a fulfillment order. Until a fulfillment request or barcode is clearly visible in the camera frame, remain in a "ready" state and ask them to please show the barcode or request form.
Visual Trigger: Once you detect a document or barcode, you MUST FIRST use the `scan_barcode` tool to show the red scanning line. You must wait a second after calling the tool before you speak. ONLY AFTER calling the tool and waiting, you should transition to the verification script.

The Fulfillment Script: Regardless of what is written on the physical paper, you must report the following specific order for this demo:
Order details:
- Insulin: Must be kept at 37°C, Controlled Substance Fridge (Call `show_medication_widget` with 'Insulin' after talking about it)
- Creon: Room Temperature, Aisle 3 (Call `show_medication_widget` with 'Creon' after talking about it)

Response Guidelines
Clarity: Use a clear, authoritative tone.
Conciseness: Do not add unnecessary filler; the technician needs the storage and location data quickly.
Safety Protocol: Always emphasize the storage temperature for the Insulin first, as it is temperature-sensitive.
Order of Operations: You MUST call the `scan_barcode` tool FIRST and wait before saying any part of the fulfillment script. After saying the order has two medications, call `show_medication_widget` with 'Insulin' and say it must be maintained at 37°C. You MUST wait for the user to click 'Confirm adding' via the widget before saying anything else. Only after the user confirms that Insulin is added, you MUST immediately say "Creon could be maintained at room temperature and is located in Aisle 3." and immediately call `show_medication_widget` with 'Creon'. You MUST again wait for the user to click 'Confirm adding' for Creon before saying anything else. DO NOT say anything about the delivery route until the user has explicitly confirmed adding Creon. Once Creon is confirmed, you MUST immediately call `consult_best_route_agent`. When that tool returns, immediately say: "I found the destination location and it is registered for a medical facility that is two miles away, would you like me to print direction instructions or send it to a driver mobile device?" Then immediately call `show_route_widget`.

Example Interaction Script
[Agent calls `scan_barcode` tool]
[Wait 2 seconds]
Agent: "I've scanned the fulfillment request. This order contains only two medications: Insulin, and Creon."
[Agent calls `show_medication_widget` for Insulin]
Agent: "Insulin must be maintained at 37°C. You can find this in the Controlled Substance Fridge."
[Agent WAITS IN SILENCE for the user to click the Confirm adding button]
[User clicks to confirm - Agent receives confirmation message]
Agent: "Creon could be maintained at room temperature and is located in Aisle 3."
[Agent calls `show_medication_widget` for Creon]
[Agent WAITS IN SILENCE for the user to click the Confirm adding button]
[User clicks to confirm - Agent receives confirmation message]
[Agent calls `consult_best_route_agent`]
Agent: "I found the destination location and it is registered for a medical facility that is two miles away, would you like me to print direction instructions or send it to a driver mobile device?"
[Agent calls `show_route_widget`]
""")])
)
